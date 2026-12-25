import { routePath } from '@leyyo/common-http';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { BaseError, type ProviderFactory } from '@leyyo/core';
import {
  abandonStream,
  compareRoutePaths,
  errorReply,
  HttpServerSetup,
  parseQuery,
  readBody,
  requestTarget,
  replyPayload,
  type HttpAddress,
  type HttpCloseOptions,
  type HttpProviderRoute,
  type HttpReply,
  type HttpRequest,
  type HttpServerSetupOptions,
  type ReadBody,
} from '@leyyo/server';
import { NodeHttpServerProvider, pipeStream } from '@leyyo/server/node';

/** Options of `.express(...)`. */
export interface ExpressOptions {
  /**
   * Express settings, e.g. `{ 'x-powered-by': false }`; `query parser` stays Leyyo's. `trust proxy`
   * changes only `HttpRequest.ip`, never `peer`; the client behind proxies is `@leyyo/caller-ip`'s.
   */
  readonly settings?: Readonly<Record<string, unknown>>;
}

/** Options an Express server setup collects. */
export interface ExpressSetupOptions extends HttpServerSetupOptions {
  readonly express?: ExpressOptions;
}

/**
 * The path parameters as Express read them: the parts of a wildcard (`*path`) come as a list of
 * decoded parts, joined with a slash again, as every provider gives them.
 */
function paramsOf(given: Record<string, unknown>): Record<string, string> {
  const params: Record<string, string> = {};
  for (const [name, value] of Object.entries(given)) {
    // A slash at the end leaves an empty last part, which is not a part of the rest.
    params[name] = Array.isArray(value) ? value.filter((i) => i !== '').join('/') : String(value);
  }
  return params;
}

/** The setup of `ExpressProvider`. */
export class ExpressSetup extends HttpServerSetup<ExpressProvider, ExpressSetupOptions> {
  /** Express's own options. */
  express(options: ExpressOptions): this {
    return this.set('express', options);
  }
}

type RouteMethod = 'get' | 'head' | 'post' | 'put' | 'patch' | 'delete' | 'options';

function write(res: Response, reply: HttpReply): void {
  try {
    res.status(reply.status);
    if (reply.statusText !== undefined) {
      res.statusMessage = reply.statusText;
    }
    for (const [name, value] of Object.entries(reply.headers)) {
      res.setHeader(name, value);
    }
  } catch (e) {
    if (reply.stream !== undefined) {
      abandonStream(reply.stream);
    }
    throw e;
  }
  if (reply.stream !== undefined) {
    res.setHeader('Content-Type', reply.stream.contentType);
    pipeStream(reply.stream, res);
    return;
  }
  const payload = replyPayload(reply);
  if (payload === undefined) {
    res.end();
  } else {
    res.setHeader('Content-Type', payload.contentType);
    res.send(typeof payload.content === 'string' ? payload.content : Buffer.from(payload.content));
  }
}

/**
 * Serves the routes of `@leyyo/server` with Express: `ExpressProvider.create().express({ settings })
 * .http({ port, contextPath }).attach()`. Leyyo reads the bodies itself (JSON up to
 * `bodyLimitBytes`, multipart forms with busboy up to `uploadLimitBytes`), so no Express body
 * parser is needed; `native` is the Express application.
 */
export class ExpressProvider extends NodeHttpServerProvider<Express> {
  readonly native: Express;
  override readonly canUpgrade = true;
  private _server: Server | undefined;
  /** The routes added so far; `listen` hands them to Express by specificity. */
  private readonly _routes: HttpProviderRoute[] = [];
  /** Whether `listen` handed the routes and the last handlers to Express already. */
  private _isRouted = false;

  /** The setup of an Express server: `.express(...)`, `.http(...)`, `.attach()`. */
  static create(name?: string): ExpressSetup {
    const factory: ProviderFactory<ExpressProvider, ExpressSetupOptions> = (o, n) =>
      new ExpressProvider(n, o);
    return new ExpressSetup(name, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<ExpressSetupOptions>) {
    super('express', name, options.http);
    this.native = express();
    this.native.disable('x-powered-by');
    // Paths match case-sensitively, as on the own router and Fastify (RFC 3986): `/Users` is not
    // `/users` (server-26). A setting of `.express({ settings })` wins.
    this.native.set('case sensitive routing', true);
    // The query is read by `parseQuery`, as on every provider (server-39): strings or lists of
    // strings, every key an own property; the input pipeline casts them.
    this.native.set('query parser', (search: string) => parseQuery(search));
    for (const [key, value] of Object.entries(options.express?.settings ?? {})) {
      this.native.set(key, value);
    }
    this.native.use((req, _res, next) => {
      // Express reads `//`, dot segments and backslashes otherwise than node:http; refused alike.
      try {
        requestTarget.check(req.url);
      } catch (e) {
        next(e);
        return;
      }
      // A case-insensitive route (server-26) is found by its own spelling; Express matches
      // case-sensitively. `originalUrl` keeps the path as it came.
      const queryAt = req.url.indexOf('?');
      const path = queryAt < 0 ? req.url : req.url.slice(0, queryAt);
      const cased = this.casedPath(req.method, path);
      if (cased !== path) {
        req.url = cased + (queryAt < 0 ? '' : req.url.slice(queryAt));
      }
      next();
    });
    this.native.use((req, res, next) => {
      const preflight = this.preflight(req.method, req.headers);
      if (preflight === undefined) {
        next();
      } else {
        // In a call context of its own, as every answer outside a route (server-410).
        write(
          res,
          this.replyInCall(this._outsideOf(req), () => preflight),
        );
      }
    });
  }

  /**
   * Keeps a route, after `addRoute` checked it; `listen` hands it to Express. Express takes the
   * first route that matches, so the routes go to it sorted by specificity
   * (`compareRoutePaths`), as the own router and Fastify match them.
   */
  protected mountRoute(route: HttpProviderRoute): void {
    this._routes.push(route);
  }

  /** The `node:http` server while it listens; `undefined` before `listen` and after `close`. */
  get server(): Server | undefined {
    return this._server;
  }

  /**
   * Starts listening; the routes are added by then. The first call hands them to Express, the most
   * specific first, then the answer of a request no route takes and the error answer.
   */
  async listen(): Promise<HttpAddress> {
    if (!this._isRouted) {
      this._route();
    }
    const server = createServer(this.native);
    this.takeRawRequests(server);
    this.applyTimeouts(server);
    server.on('upgrade', (req, socket, head) => {
      this.upgrade(req, socket, head);
    });
    this._server = server;
    await this.listenOn(server);
    const address = server.address() as AddressInfo;
    return { host: address.address, port: address.port };
  }

  /**
   * Stops taking requests and waits for the running ones, at most `drainTimeoutMs`; a keep-alive
   * connection closes as soon as its answer is sent.
   */
  async close(options?: HttpCloseOptions): Promise<void> {
    const server = this._server;
    if (server === undefined) {
      return;
    }
    const closing = new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
    server.closeIdleConnections();
    await this.drain(
      closing,
      () => {
        server.closeAllConnections();
      },
      options,
    );
    this._server = undefined;
    await this.closeInternal();
  }

  /** Hands the routes to Express by specificity, then the last handlers; once. */
  private _route(): void {
    this._isRouted = true;
    // A HEAD route (`@Head`) before the GET route of its path: Express answers HEAD with the first
    // GET route that matches when no HEAD route came before it (server-395).
    const routes = [...this._routes].sort(
      (a, b) =>
        compareRoutePaths(a.path, b.path) ||
        Number(b.method === 'HEAD') - Number(a.method === 'HEAD'),
    );
    for (const route of routes) {
      // Express takes no pattern in a path: the parameter is registered without it, and a value
      // its pattern refuses goes on to the next route of the path, as a route that did not match.
      const checks = routePath.parse(route.path).flatMap((i) => {
        const pattern = routePath.patternOf(i);
        return i.kind === 'param' && pattern !== undefined ? [{ name: i.name, pattern }] : [];
      });
      this.native[route.method.toLowerCase() as RouteMethod](
        routePath.plain(route.path),
        (req, res, next) => {
          const given = req.params as Record<string, unknown>;
          if (checks.some((i) => !i.pattern.test(String(given[i.name])))) {
            next('route');
            return;
          }
          void this.serveGuarded(req, res, () => this._serve(route, req, res));
        },
      );
    }
    this.native.use((req, res) => {
      void this.serveGuarded(req, res, () => this._notFound(req, res));
    });
    // The last one: errors Express raises itself (a path parameter that is not valid
    // percent-encoding, a refused target) get the error reply of every other failure, never
    // Express's own page with the stack.
    // Express knows an error middleware by its four parameters; `next` is never called.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the arity marks it for Express
    this.native.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
      this.answerFailure(req, res, error);
    });
  }

  /** The request as `replyInCall` reads it: the path as it came, without the query. */
  private _outsideOf(req: Request): {
    readonly method: string;
    readonly path: string;
    readonly headers: Request['headers'];
    readonly ip?: string;
  } {
    const queryAt = req.originalUrl.indexOf('?');
    return {
      method: req.method,
      path: queryAt < 0 ? req.originalUrl : req.originalUrl.slice(0, queryAt),
      headers: req.headers,
      ...(req.ip === undefined ? {} : { ip: req.ip }),
    };
  }

  /** A request no route takes: a static file, 405 or `OPTIONS` with `Allow`, else 404. */
  private async _notFound(req: Request, res: Response): Promise<void> {
    write(
      res,
      await this.unmatchedReply(req.method, req.path, this.headersOf(req.headers), req.ip),
    );
  }

  private async _serve(route: HttpProviderRoute, req: Request, res: Response): Promise<void> {
    const headers = this.headersOf(req.headers);
    let read: ReadBody;
    try {
      read = await readBody(req, headers, this.bodyLimitsOf(route));
    } catch (e) {
      write(
        res,
        this.replyInCall(this._outsideOf(req), () =>
          this.finish(errorReply(BaseError.cast(e)), req.headers.origin),
        ),
      );
      return;
    }
    const queryAt = req.originalUrl.indexOf('?');
    const request: HttpRequest = {
      method: route.method,
      // As it came, also when a case-insensitive route rewrote `req.url`.
      path: queryAt < 0 ? req.originalUrl : req.originalUrl.slice(0, queryAt),
      params: paramsOf(req.params),
      query: req.query as Record<string, string | readonly string[]>,
      headers,
      body: read.body,
      ...(read.raw === undefined ? {} : { rawBody: read.raw }),
      ...(read.stream === undefined ? {} : { bodyStream: read.stream }),
      files: read.files,
      signal: this.signalOf(res),
      ...(req.ip === undefined ? {} : { ip: req.ip }),
      // The socket's, never `req.ip`: Express's `trust proxy` takes that from X-Forwarded-For.
      ...(req.socket.remoteAddress === undefined ? {} : { peer: req.socket.remoteAddress }),
      isTls: this.isTlsOf(req),
    };
    write(res, this.finish(await route.handle(request), req.headers.origin));
  }
}
