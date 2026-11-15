import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { BaseError, type ProviderFactory } from '@leyyo/core';
import {
  errorReply,
  HttpServerProvider,
  HttpServerSetup,
  readBody,
  requestTarget,
  RouteNotFoundError,
  pipeStream,
  replyPayload,
  type HttpAddress,
  type HttpProviderRoute,
  type HttpReply,
  type HttpRequest,
  type HttpServerSetupOptions,
  type ReadBody,
} from '@leyyo/server';

/** Options of `.express(...)`. */
export interface ExpressOptions {
  /** Express settings, e.g. `{ 'trust proxy': true }`; `query parser` stays Leyyo's. */
  readonly settings?: Readonly<Record<string, unknown>>;
}

/** Options an Express server setup collects. */
export interface ExpressSetupOptions extends HttpServerSetupOptions {
  readonly express?: ExpressOptions;
}

/** The setup of `ExpressProvider`. */
export class ExpressSetup extends HttpServerSetup<ExpressProvider, ExpressSetupOptions> {
  /** Express's own options. */
  express(options: ExpressOptions): this {
    return this.set('express', options);
  }
}

type RouteMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

function write(res: Response, reply: HttpReply): void {
  res.status(reply.status);
  if (reply.statusText !== undefined) {
    res.statusMessage = reply.statusText;
  }
  for (const [name, value] of Object.entries(reply.headers)) {
    res.setHeader(name, value);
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
export class ExpressProvider extends HttpServerProvider<Express> {
  readonly native: Express;
  override readonly canUpgrade = true;
  private _server: Server | undefined;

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
    for (const [key, value] of Object.entries(options.express?.settings ?? {})) {
      this.native.set(key, value);
    }
    // Query values are strings or lists of strings; the input pipeline casts them.
    this.native.set('query parser', 'simple');
    this.native.use((req, _res, next) => {
      // Express reads `//`, dot segments and backslashes otherwise than node:http; refused alike.
      try {
        requestTarget.check(req.url);
      } catch (e) {
        next(e);
        return;
      }
      next();
    });
    this.native.use((req, res, next) => {
      const preflight = this.preflight(req.method, req.headers);
      if (preflight === undefined) {
        next();
      } else {
        write(res, preflight);
      }
    });
  }

  /** Registers a route with the framework, after `addRoute` checked it. */
  protected mountRoute(route: HttpProviderRoute): void {
    this.native[route.method.toLowerCase() as RouteMethod](route.path, (req, res) => {
      void this.serveGuarded(req, res, () => this._serve(route, req, res));
    });
  }

  /** The `node:http` server while it listens; `undefined` before `listen` and after `close`. */
  get server(): Server | undefined {
    return this._server;
  }

  /** Starts listening; the routes are registered by then. */
  async listen(): Promise<HttpAddress> {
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
    const server = createServer(this.native);
    this.applyTimeouts(server);
    server.on('upgrade', (req, socket, head) => {
      this.upgrade(req, socket, head);
    });
    this._server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, this.host, () => {
        resolve();
      });
    });
    const address = server.address() as AddressInfo;
    return { host: address.address, port: address.port };
  }

  /** Stops taking requests and waits for the running ones. */
  async close(): Promise<void> {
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
    await this.drain(closing, () => {
      server.closeAllConnections();
    });
    this._server = undefined;
  }

  /** A request no route takes: a static file (`httpStatic`), else 404. */
  private async _notFound(req: Request, res: Response): Promise<void> {
    const file = await this.staticReply(req.method, req.path, this.headersOf(req.headers));
    write(
      res,
      file ??
        this.finish(
          errorReply(new RouteNotFoundError({ method: req.method, path: req.path })),
          req.headers.origin,
        ),
    );
  }

  private async _serve(route: HttpProviderRoute, req: Request, res: Response): Promise<void> {
    const headers = this.headersOf(req.headers);
    let read: ReadBody;
    try {
      read = await readBody(req, headers, this.bodyLimitsOf(route));
    } catch (e) {
      write(res, this.finish(errorReply(BaseError.cast(e)), req.headers.origin));
      return;
    }
    const request: HttpRequest = {
      method: route.method,
      path: req.path,
      params: req.params as Record<string, string>,
      query: req.query as Record<string, string | readonly string[]>,
      headers,
      body: read.body,
      files: read.files,
      ...(req.ip === undefined ? {} : { ip: req.ip }),
    };
    write(res, this.finish(await route.handle(request), req.headers.origin));
  }
}
