import { AsyncLocalStorage } from 'node:async_hooks';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';
import { BaseError, logger, type ProviderFactory } from '@leyyo/core';
import {
  BodyTooLargeError,
  errorReply,
  HttpServerSetup,
  InvalidBodyError,
  InvalidPathError,
  parseQuery,
  readBody,
  replyHeaders,
  replyPayload,
  requestTarget,
  type HttpAddress,
  type HttpCloseOptions,
  type HttpProviderRoute,
  type HttpReply,
  type HttpServerSetupOptions,
  type ReadBody,
  routeParamNameOf,
  routeParamNamesOf,
  routeShapeOf,
} from '@leyyo/server';
import { NodeHttpServerProvider, guardStall, logStreamFailure } from '@leyyo/server/node';

const log = logger.named('leyyo.http.FastifyProvider');

/**
 * Runs work in the async context this module was loaded in (none, imported at the top of the
 * application): the server listens in it, so its requests carry no context of the code that
 * started it, which each request would copy (common-1892).
 */
const outsideContexts = AsyncLocalStorage.snapshot();

/** Options a Fastify server setup collects. */
export interface FastifySetupOptions extends HttpServerSetupOptions {
  readonly fastify?: FastifyServerOptions;
}

/** The setup of `FastifyProvider`. */
export class FastifySetup extends HttpServerSetup<FastifyProvider, FastifySetupOptions> {
  /**
   * Fastify's own options; `bodyLimit` is Leyyo's (`bodyLimitBytes`) and is overridden.
   * `requestTimeout` and `keepAliveTimeout` win over the timeouts of `.http(...)`.
   */
  fastify(options: FastifyServerOptions): this {
    return this.set('fastify', options);
  }
}

function write(reply: FastifyReply, answer: HttpReply): FastifyReply {
  void reply.code(answer.status).headers(replyHeaders(answer));
  if (answer.statusText !== undefined) {
    reply.raw.statusMessage = answer.statusText;
  }
  if (answer.stream !== undefined && reply.request.method === 'HEAD') {
    // A HEAD request answered by a GET route: the head alone, the stream never read.
    answer.stream.stop?.();
    void Promise.resolve(answer.stream.chunks[Symbol.asyncIterator]().return?.()).catch(
      () => undefined,
    );
    // An empty stream, not `send()`: Fastify's HEAD route keeps the Content-Length of a stream
    // but writes `0` for no payload.
    return reply.type(answer.stream.contentType).send(Readable.from([]));
  }
  if (answer.stream !== undefined) {
    // Fastify pipes the stream and destroys it when the client goes away (`return()`); a client
    // that reads nothing for `streamWriteStallMs` is cut, as on the other providers.
    const stream = answer.stream;
    const source = Readable.from(guardStall(stream, reply.raw));
    // Fastify logs a failing stream with its own logger, which a leyyo application has off.
    source.once('error', (e: unknown) => {
      logStreamFailure(stream, e);
    });
    return reply.type(stream.contentType).send(source);
  }
  const payload = replyPayload(answer);
  return payload === undefined
    ? reply.send()
    : reply.type(payload.contentType).send(
        // Bytes, never text: a text answer a client does not read is held three times.
        typeof payload.content === 'string'
          ? Buffer.from(payload.content, 'utf8')
          : Buffer.from(payload.content),
      );
}

/** The status of an error Fastify raised itself (body parsing), if it has one. */
function statusOf(error: unknown): number | undefined {
  const status = (error as { statusCode?: unknown } | undefined)?.statusCode;
  return typeof status === 'number' ? status : undefined;
}

/** A body Fastify leaves unread, for `readBody` (a class, so a parsed body is never taken for it). */
class UnreadBody {
  constructor(readonly stream: AsyncIterable<Uint8Array>) {}
}

/** The names of the path parameters of a route path, in order: `/a/:id/:part` → `['id', 'part']`. */
function namesOf(path: string): string[] {
  return routeParamNamesOf(path);
}

/**
 * A route path as Fastify's router (find-my-way) takes it: the pattern of a parameter anchored at
 * both ends (`:id(\\d+)` → `:id(^(?:\\d+)$)`), a wildcard without its name (`*path` → `*`).
 */
function urlOf(path: string): string {
  return path
    .split('/')
    .map((part) => {
      if (part.startsWith('*')) {
        return '*';
      }
      const open = part.indexOf('(');
      return part.startsWith(':') && open > 0 && part.endsWith(')')
        ? `${part.slice(0, open)}(^(?:${part.slice(open + 1, -1)})$)`
        : part;
    })
    .join('/');
}

/**
 * The path parameters under the names of the route: Fastify gives what a wildcard took as `*`.
 * `undefined` when the wildcard took nothing (`/files/` for `/files/*path`), which is no match.
 */
function givenOf(path: string, given: Record<string, string>): Record<string, string> | undefined {
  const last = path.slice(path.lastIndexOf('/') + 1);
  if (!last.startsWith('*')) {
    return given;
  }
  const { '*': rest, ...others } = given;
  // A slash at the end is not a part of the rest.
  const value = (rest ?? '').replace(/\/$/, '');
  return value === '' ? undefined : { ...others, [routeParamNameOf(last)]: value };
}

/**
 * The `onSend` of the `HEAD` routes of `FastifyProvider` (server-395), as Fastify's own `HEAD`
 * route of a `GET` route sends: no body, with the `Content-Length` of the body it would have; a
 * stream is drained unread and keeps the `Content-Length` the handler set, and an answer without a
 * body keeps the handler's or says `0`.
 * @see RFC 9110 9.3.2
 */
function headOnSend(
  _req: FastifyRequest,
  reply: FastifyReply,
  payload: unknown,
  done: (error: null, payload: null) => void,
): void {
  if (payload instanceof Readable) {
    payload.resume();
  } else if (typeof payload === 'string' || payload instanceof Uint8Array) {
    void reply.header('content-length', String(Buffer.byteLength(payload)));
  } else if (!reply.hasHeader('content-length')) {
    void reply.header('content-length', '0');
  }
  done(null, null);
}

/** The code of an error Fastify raised (`FST_ERR_BAD_URL`). */
function codeOf(error: unknown): unknown {
  return (error as { code?: unknown } | undefined)?.code;
}

/**
 * Serves the routes of `@leyyo/server` with Fastify: `FastifyProvider.create().fastify({ ... })
 * .http({ port, contextPath }).attach()`; `native` is the Fastify instance. Bodies and queries are
 * read by `readBody` and `parseQuery` of `@leyyo/server`, never by Fastify's own parsers, so a
 * request reads alike on every provider (server-39): JSON (`+json` too) with `__proto__` an own
 * key, text and XML as text, other media types as bytes, url-encoded and multipart forms within
 * `bodyLimitBytes` and `uploadLimitBytes`.
 */
export class FastifyProvider extends NodeHttpServerProvider<FastifyInstance> {
  readonly native: FastifyInstance;
  override readonly canUpgrade = true;

  /** The setup of a Fastify server: `.fastify(...)`, `.http(...)`, `.attach()`. */
  static create(name?: string): FastifySetup {
    const factory: ProviderFactory<FastifyProvider, FastifySetupOptions> = (o, n) =>
      new FastifyProvider(n, o);
    return new FastifySetup(name, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<FastifySetupOptions>) {
    super('fastify', name, options.http);
    if (options.fastify?.bodyLimit !== undefined) {
      log.warn('fastify bodyLimit is overridden by the leyyo bodyLimitBytes option', {
        bodyLimitBytes: this.bodyLimitBytes,
      });
    }
    const { requestTimeoutMs, keepAliveTimeoutMs, headersTimeoutMs } = this.timeouts;
    this.native = Fastify({
      requestTimeout: requestTimeoutMs,
      keepAliveTimeout: keepAliveTimeoutMs,
      // A request past its limit answers the 408 of leyyo, not Fastify's (server-540).
      clientErrorHandler: (e, socket) => {
        this.answerClientError(e, socket);
      },
      // A URL Fastify cannot read answers like every other failure, with the leyyo headers.
      frameworkErrors: (error, req, reply) => {
        const mapped =
          codeOf(error) === 'FST_ERR_BAD_URL'
            ? InvalidPathError.from(error)
            : BaseError.cast(error);
        void write(
          reply,
          this.replyInCall(this._outsideOf(req), () =>
            this.finish(errorReply(mapped), req.headers.origin),
          ),
        );
      },
      ...options.fastify,
      // A case-insensitive route (server-26) is found by its own spelling: find-my-way has no
      // case option per route. A `rewriteUrl` of the setup runs first; `originalUrl` keeps the
      // path as it came.
      rewriteUrl: (req) => {
        const given = options.fastify?.rewriteUrl;
        const url = (given === undefined ? req.url : given.call(this.native, req)) ?? '/';
        const queryAt = url.indexOf('?');
        const path = queryAt < 0 ? url : url.slice(0, queryAt);
        return this.casedPath(req.method ?? 'GET', path) + (queryAt < 0 ? '' : url.slice(queryAt));
      },
      // `/orders/` finds `/orders`, as on the own router and Express.
      routerOptions: { ignoreTrailingSlash: true, ...options.fastify?.routerOptions },
      bodyLimit: this.bodyLimitBytes,
    });
    this.native.server.headersTimeout = headersTimeoutMs;
    // Before the limits and Fastify's own routing: a raw path never reaches Fastify.
    this.takeRawRequests(this.native.server);
    this.applyLimits(this.native.server);
    this.native.server.on('upgrade', (req, socket, head) => {
      this.upgrade(req, socket, head);
    });
    // Fastify's parsers read JSON with `__proto__` refused, vendor `+json` and XML as bytes;
    // the body stays unread here and `readBody` reads it in the route, as on the other providers.
    this.native.removeAllContentTypeParsers();
    this.native.addContentTypeParser('*', (_req, payload, done) => {
      done(null, new UnreadBody(payload));
    });
    this.native.addHook('onRequest', async (req, reply) => {
      // Fastify reads `//`, dot segments and backslashes otherwise than node:http; refused alike.
      try {
        requestTarget.check(req.raw.url ?? '/');
      } catch (e) {
        return write(
          reply,
          this.replyInCall(this._outsideOf(req), () =>
            this.finish(errorReply(e), req.headers.origin),
          ),
        );
      }
      const preflight = this.preflight(req.method, req.headers);
      if (preflight !== undefined) {
        // In a call context of its own, as every answer outside a route (server-410).
        return write(
          reply,
          this.replyInCall(this._outsideOf(req), () => preflight),
        );
      }
      return undefined;
    });
    this.native.setNotFoundHandler(async (req, reply) => {
      const path = req.url.split('?', 1)[0] ?? req.url;
      return write(
        reply,
        await this.unmatchedReply(req.method, path, this.headersOf(req.headers), req.ip),
      );
    });
    this.native.setErrorHandler((error, req, reply) => {
      const status = statusOf(error);
      const mapped =
        status === 413
          ? BodyTooLargeError.from(error, { limitBytes: this.bodyLimitBytes })
          : status !== undefined && status >= 400 && status < 500
            ? InvalidBodyError.from(error)
            : BaseError.cast(error);
      // A header the handler set may be the failure itself (one Node refuses to write); the
      // error answer starts clean, as on node:http (`answerFailure`).
      for (const name of Object.keys(reply.getHeaders())) {
        reply.removeHeader(name);
      }
      for (const name of reply.raw.getHeaderNames()) {
        reply.raw.removeHeader(name);
      }
      return write(
        reply,
        this.replyInCall(this._outsideOf(req), () =>
          this.finish(errorReply(mapped), req.headers.origin),
        ),
      );
    });
  }

  /** The request as `replyInCall` reads it: the path as it came, without the query. */
  private _outsideOf(req: {
    readonly method: string;
    readonly url: string;
    readonly originalUrl?: string;
    readonly headers: FastifyRequest['headers'];
    readonly ip?: string;
  }): {
    readonly method: string;
    readonly path: string;
    readonly headers: FastifyRequest['headers'];
    readonly ip?: string;
  } {
    const url = req.originalUrl ?? req.url;
    const queryAt = url.indexOf('?');
    return {
      method: req.method,
      path: queryAt < 0 ? url : url.slice(0, queryAt),
      headers: req.headers,
      ...(req.ip === undefined ? {} : { ip: req.ip }),
    };
  }

  /**
   * Registers a route with the framework, after `addRoute` checked it. The `HEAD` requests of a
   * path go to one Fastify route of its own (`_mountHead`), so a `HEAD` route (`@Head`) wins over
   * the `GET` route of its path whichever is added first (server-395); Fastify's own `HEAD` route
   * of a `GET` route is left out.
   */
  protected mountRoute(route: HttpProviderRoute): void {
    if (route.method === 'GET' || route.method === 'HEAD') {
      this._mountHead(route);
    }
    if (route.method === 'HEAD') {
      return;
    }
    this.native.route({
      method: route.method,
      url: urlOf(route.path),
      ...(route.method === 'GET' ? { exposeHeadRoute: false } : {}),
      handler: (req, reply) => {
        const params = givenOf(route.path, req.params as Record<string, string>);
        if (params === undefined) {
          reply.callNotFound();
          return;
        }
        return this._serve(route, req, reply, params);
      },
    });
  }

  /**
   * The `HEAD` requests of a path, by its shape (parameters unnamed, no trailing slash): the
   * `HEAD` route of the path when it has one, else its `GET` route.
   */
  private readonly _heads = new Map<
    string,
    { head?: HttpProviderRoute; get?: HttpProviderRoute; readonly names: readonly string[] }
  >();

  /**
   * Adds a `GET` or `HEAD` route to the `HEAD` answer of its path; the first of a path registers a
   * Fastify `HEAD` route that serves the `HEAD` route when there is one, else the `GET` route,
   * without a body (`headOnSend`). Path parameters are handed on under the names of the route
   * served, by their place.
   */
  private _mountHead(route: HttpProviderRoute): void {
    const shape = routeShapeOf(route.path).replace(/(.)\/$/, '$1');
    let slot = this._heads.get(shape);
    if (slot === undefined) {
      const own: { head?: HttpProviderRoute; get?: HttpProviderRoute; names: string[] } = {
        names: namesOf(route.path),
      };
      slot = own;
      this._heads.set(shape, own);
      this.native.route({
        method: 'HEAD',
        url: urlOf(route.path),
        onSend: headOnSend,
        handler: (req, reply) => {
          const served = own.head ?? own.get;
          if (served === undefined) {
            // Never: the slot is made for the route that is served.
            reply.callNotFound();
            return;
          }
          // The slot's route named the parameters Fastify gives; a wildcard is its last one.
          const given = givenOf(route.path, req.params as Record<string, string>);
          if (given === undefined) {
            reply.callNotFound();
            return;
          }
          const names = namesOf(served.path);
          const params = Object.fromEntries(
            names.map((name, index) => [name, given[own.names[index] ?? name] ?? '']),
          );
          return this._serve(served, req, reply, params);
        },
      });
    }
    if (route.method === 'HEAD') {
      slot.head = route;
    } else {
      slot.get = route;
    }
  }

  /** Reads the body of a request within the route's limits and answers it through `route`. */
  private async _serve(
    route: HttpProviderRoute,
    req: FastifyRequest,
    reply: FastifyReply,
    params: Record<string, string>,
  ): Promise<FastifyReply> {
    const headers = this.headersOf(req.headers);
    let read: ReadBody;
    try {
      read =
        req.body instanceof UnreadBody
          ? await readBody(req.body.stream, headers, this.bodyLimitsOf(route))
          : { body: undefined, files: {} };
    } catch (e) {
      return write(
        reply,
        this.replyInCall(this._outsideOf(req), () =>
          this.finish(errorReply(BaseError.cast(e)), req.headers.origin),
        ),
      );
    }
    const queryAt = req.url.indexOf('?');
    const pathEnd = req.originalUrl.indexOf('?');
    const answer = await route.handle({
      method: route.method,
      // As it came, also when a case-insensitive route rewrote the URL.
      path: pathEnd < 0 ? req.originalUrl : req.originalUrl.slice(0, pathEnd),
      params,
      query: parseQuery(queryAt < 0 ? '' : req.url.slice(queryAt)),
      headers,
      body: read.body,
      ...(read.raw === undefined ? {} : { rawBody: read.raw }),
      ...(read.stream === undefined ? {} : { bodyStream: read.stream }),
      files: read.files,
      ip: req.ip,
      // The socket's, never `req.ip`: Fastify's `trustProxy` takes that from X-Forwarded-For.
      ...(req.raw.socket.remoteAddress === undefined ? {} : { peer: req.raw.socket.remoteAddress }),
      isTls: this.isTlsOf(req.raw),
      signal: this.signalOf(reply.raw),
    });
    return write(reply, this.finish(answer, req.headers.origin));
  }

  /** Starts listening; the routes are registered by then. */
  async listen(): Promise<HttpAddress> {
    await outsideContexts(() => this.native.listen({ port: this.port, host: this.host }));
    this.watchErrors(this.native.server);
    this.watchAnswers(this.native.server);
    await this.listenInternal();
    const address = this.native.server.address() as AddressInfo;
    return { host: address.address, port: address.port };
  }

  /**
   * Stops taking requests and waits for the running ones, at most `drainTimeoutMs`; a keep-alive
   * connection closes as soon as its answer is sent.
   */
  async close(options?: HttpCloseOptions): Promise<void> {
    await this.drain(
      this.native.close(),
      () => {
        this.native.server.closeAllConnections();
      },
      options,
    );
    await this.closeInternal();
  }
}
