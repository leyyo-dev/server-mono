import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { Readable, type Duplex } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { STATUS_CODES } from 'node:http';
import type { Socket } from 'node:net';
import { Server as TlsServer } from 'node:tls';
import { asl, BaseError, config, correlation, DeveloperError, logger } from '@leyyo/core';
import { ServerConfig } from '../config/server.config.ts';
import { readBody, type ReadBody } from './body.ts';
import { errorReply } from './errors.ts';
import { RequestTooSlowError } from './errors/request-too-slow.error.ts';
import { RouteNotFoundError } from './errors/route-not-found.error.ts';
import { httpCall } from './http-call.ctx.ts';
import { requestTarget } from './request-target.ts';
import {
  type HttpAddress,
  type HttpCloseOptions,
  type HttpProviderRoute,
  type HttpRawPath,
  type HttpReply,
  HttpServerProvider,
  type HttpServerOptions,
  replyHeaders,
  replyPayload,
} from './provider.ts';
import { HttpRouter, parseQuery } from './router.ts';
import { abandonStream, pipeStream } from './stream.ts';
import { FQN } from '../leyyo/namespace.ts';

/** How often a warning of connections past `maxConnections` comes at most. */
const DROP_WARN_EVERY_MS = 60_000;

/**
 * Runs work in the async context this module was loaded in: none, when the application imports
 * it at its top. A server listens in it, so its connections and requests carry no context of the
 * code that started it (the lifecycle hook with its clock, the app's context): every request
 * copied them into its own context, and a request saw the app's values before its call opened
 * one (common-1892).
 */
const outsideContexts = AsyncLocalStorage.snapshot();
const log = logger.named(FQN.of('NodeHttpServerProvider'));

/** The share of a close's time kept for cutting the connections after the drain (`close`). */
const CLOSE_MARGIN_SHARE = 0.1;
/** The most a close keeps for cutting the connections after the drain. */
const CLOSE_MARGIN_MAX_MS = 1_000;

/** The timeouts of a server on `node:http`, as every provider on it applies them. */
export interface HttpServerTimeouts {
  readonly requestTimeoutMs: number;
  readonly headersTimeoutMs: number;
  readonly keepAliveTimeoutMs: number;
  /** How often Node looks for requests past their limits (`connectionsCheckingInterval`). */
  readonly timeoutCheckMs: number;
  /** The most connections at once; `undefined` for no limit. */
  readonly maxConnections: number | undefined;
  /** How long a connection may stay silent (`server.timeout`); `undefined` for Node's (off). */
  readonly socketTimeoutMs: number | undefined;
  /**
   * The most connections of one address still sending their first headers; `undefined` for no
   * limit (server-564).
   */
  readonly maxPendingHeadersPerAddress: number | undefined;
}

/** The fewest milliseconds between two looks for requests past their limits. */
const TIMEOUT_CHECK_MIN_MS = 250;
/** Node's own interval, the most a look waits. */
const TIMEOUT_CHECK_MAX_MS = 30_000;

/**
 * The HTTP servers on Node.js's `node:http` (Node, Express, Fastify): the parts a fetch runtime
 * (an edge runtime) does not have, named as such (`docs/edge.md` E8 of leyyo/common-mono): the
 * timeouts against slow clients, the listen with its permanent `'error'` listener, the guarded
 * serving of a request, the hand-over of protocol upgrades and the drain of a close. The function
 * platforms extend `HttpFunctionProvider` instead.
 */
export abstract class NodeHttpServerProvider<N = unknown> extends HttpServerProvider<N> {
  /** The timeouts of the `node:http` server (`applyTimeouts`). */
  readonly timeouts: HttpServerTimeouts;
  override readonly canServeRaw: boolean = true;
  /** The servers whose requests `takeRawRequests` looks at first. */
  private readonly _rawTaken = new WeakSet<Server>();
  /**
   * The sockets of upgrades still open, cut when `close` runs out of time: Node's
   * `closeAllConnections` does not reach them, and the server's close waits for them.
   */
  private readonly _upgraded = new Set<Duplex>();
  /** The internal port of the setup (`.http({ internalPort })`); unset, the config's is read. */
  private readonly _internalPort: number | undefined;
  /** The internal routes, served by the internal listener only (app-2). */
  private readonly _internalRouter = new HttpRouter();
  /** The internal listener, once it listens. */
  private _internalServer: Server | undefined;
  /** The servers with the permanent `'error'` listener of `watchErrors`. */
  private readonly _watched = new WeakSet<Server>();
  /** The servers whose answers `watchAnswers` follows. */
  private readonly _answered = new WeakSet<Server>();
  /** The servers whose dropped connections `applyLimits` warns of. */
  private readonly _dropWatched = new WeakSet<Server>();
  /** The servers whose connections still sending headers `applyLimits` counts per address. */
  private readonly _pendingWatched = new WeakSet<Server>();
  /** The servers whose client errors `applyLimits` answers. */
  private readonly _clientErrors = new WeakSet<Server>();
  /** The answers being written on a `node:http` server (`watchAnswers`), for `drain`. */
  private readonly _answers = new Set<ServerResponse>();
  /**
   * The open connections of the servers `watchAnswers` follows, with the bytes each had read when
   * it came (over TLS those of its handshake): `drain` closes the ones that sent nothing since.
   */
  private readonly _connections = new Map<Socket, number>();
  /** The stall timers of the answers whose bytes wait in their socket (`_armStall`). */
  private readonly _stalls = new Map<ServerResponse, ReturnType<typeof setTimeout>>();
  /** Whether `drain` runs: an answer then closes its keep-alive connection. */
  private _isDraining = false;
  /**
   * The context the server was told to listen in (the application's), taken by `listenOutside`:
   * what the server says without a request (`inListenContext`) is said in it.
   */
  private _listenContext: (<R>(work: () => R) => R) | undefined;

  /**
   * Takes what every HTTP server takes, and the timeouts of `node:http`.
   * @throws {DeveloperError} those of `HttpServerProvider`, and `leyyo.http.headers-timeout`.
   */
  protected constructor(tech: string, name: string | undefined, options: HttpServerOptions = {}) {
    super(tech, name, options);
    this._internalPort = options.internalPort;
    this.timeouts = {
      requestTimeoutMs: this.requestTimeoutMs,
      headersTimeoutMs: options.headersTimeoutMs ?? 60_000,
      keepAliveTimeoutMs: options.keepAliveTimeoutMs ?? 72_000,
      timeoutCheckMs: 0,
      maxConnections: options.maxConnections,
      socketTimeoutMs: options.socketTimeoutMs,
      maxPendingHeadersPerAddress: options.maxPendingHeadersPerAddress,
    };
    const { requestTimeoutMs, headersTimeoutMs } = this.timeouts;
    this.timeouts = {
      ...this.timeouts,
      timeoutCheckMs:
        options.timeoutCheckMs ?? this._timeoutCheckOf(requestTimeoutMs, headersTimeoutMs),
    };
    for (const [field, value, min] of [
      ['timeoutCheckMs', options.timeoutCheckMs, 1],
      ['maxConnections', options.maxConnections, 0],
      ['socketTimeoutMs', options.socketTimeoutMs, 0],
      ['maxPendingHeadersPerAddress', options.maxPendingHeadersPerAddress, 1],
    ] as const) {
      if (value !== undefined && (!Number.isSafeInteger(value) || value < min)) {
        throw new DeveloperError(
          'leyyo.http.invalid-limit',
          `${field} must be a whole number from ${String(min)}, not ${String(value)}`,
          {
            field,
            value,
            hint: `${field} is an option of the node:http servers; Node.js takes whole numbers only.`,
            fix: `Give ${field} a whole number in .http({ ${field}: ... }), or leave it out.`,
          },
        );
      }
    }
    if (requestTimeoutMs > 0 && headersTimeoutMs > requestTimeoutMs) {
      throw new DeveloperError(
        'leyyo.http.headers-timeout',
        `headersTimeoutMs (${String(headersTimeoutMs)}) is longer than requestTimeoutMs (${String(requestTimeoutMs)})`,
        {
          headersTimeoutMs,
          requestTimeoutMs,
          hint: 'The headers are a part of the request; Node.js refuses a headers timeout longer than the request timeout.',
          fix: 'Give headersTimeoutMs a value up to requestTimeoutMs in .http({ ... }), or leave it out (60 seconds).',
        },
      );
    }
  }

  /**
   * Sets the timeouts (`timeouts`) on the `node:http` server of a provider, so a slow client
   * (slowloris) cannot hold a connection; the providers on `node:http` call it once.
   */
  protected applyTimeouts(server: Server): void {
    server.requestTimeout = this.timeouts.requestTimeoutMs;
    server.headersTimeout = this.timeouts.headersTimeoutMs;
    server.keepAliveTimeout = this.timeouts.keepAliveTimeoutMs;
    this.applyLimits(server);
  }

  /**
   * Sets how often Node looks for requests past their limits and the most connections, before the
   * server listens (Node starts its look on `'listening'`); `applyTimeouts` calls it, a provider
   * that sets the timeouts through its framework calls it itself.
   */
  protected applyLimits(server: Server): void {
    // A server option of Node (`createServer({ connectionsCheckingInterval })`) that its types
    // do not show as a property; Node reads the property when the server starts listening.
    (server as Server & { connectionsCheckingInterval: number }).connectionsCheckingInterval =
      this.timeouts.timeoutCheckMs;
    if (this.timeouts.socketTimeoutMs !== undefined) {
      server.timeout = this.timeouts.socketTimeoutMs;
    }
    if (this.timeouts.maxConnections !== undefined) {
      server.maxConnections = this.timeouts.maxConnections;
      this._warnDrops(server, this.timeouts.maxConnections);
    }
    if (this.timeouts.maxPendingHeadersPerAddress !== undefined) {
      this._limitPendingHeaders(server, this.timeouts.maxPendingHeadersPerAddress);
    }
    // A framework with its own answer to client errors (Fastify) hands them to `answerClientError`.
    if (!this._clientErrors.has(server) && server.listenerCount('clientError') === 0) {
      this._clientErrors.add(server);
      server.on('clientError', (e: unknown, socket: Duplex) => {
        this.answerClientError(e, socket);
      });
    }
  }

  /**
   * Counts the connections of each address until their first request has its headers (Node's
   * `'request'`, `'checkContinue'`, `'checkExpectation'` or `'upgrade'`) or they close; a
   * connection past `max` for its address is destroyed as it comes, without a byte, like Node's
   * own `maxConnections` (server-564). One warning for the first, then at most one a minute.
   */
  private _limitPendingHeaders(server: Server, max: number): void {
    if (this._pendingWatched.has(server)) {
      return;
    }
    this._pendingWatched.add(server);
    const pending = new Map<string, number>();
    const counted = new WeakMap<Duplex, string>();
    const release = (socket: Duplex): void => {
      const address = counted.get(socket);
      if (address === undefined) {
        return;
      }
      counted.delete(socket);
      const left = (pending.get(address) ?? 1) - 1;
      if (left <= 0) {
        pending.delete(address);
      } else {
        pending.set(address, left);
      }
    };
    let refused = 0;
    let warnedAt: number | undefined;
    server.on('connection', (socket: Duplex & { remoteAddress?: string }) => {
      const address = socket.remoteAddress;
      if (address === undefined) {
        return;
      }
      const count = pending.get(address) ?? 0;
      if (count >= max) {
        socket.destroy();
        refused++;
        const now = Date.now();
        if (warnedAt === undefined || now - warnedAt >= DROP_WARN_EVERY_MS) {
          const fields = { provider: this.label, maxPendingHeadersPerAddress: max, refused };
          this.inListenContext(() => {
            log.warn(
              'connections still sending headers past maxPendingHeadersPerAddress were closed',
              fields,
            );
          });
          warnedAt = now;
          refused = 0;
        }
        return;
      }
      pending.set(address, count + 1);
      counted.set(socket, address);
      socket.once('close', () => {
        release(socket);
      });
    });
    const arrived = (request: IncomingMessage): void => {
      release(request.socket);
    };
    for (const event of ['request', 'checkContinue', 'checkExpectation', 'upgrade'] as const) {
      server.prependListener(event, arrived);
    }
  }

  /**
   * Node closes a connection past `maxConnections` without a byte and without a word (`'drop'`):
   * one warning for the first, then at most one a minute with the count since the last, so a limit
   * set too low shows in the log without a line per connection.
   */
  private _warnDrops(server: Server, maxConnections: number): void {
    if (this._dropWatched.has(server)) {
      return;
    }
    this._dropWatched.add(server);
    let dropped = 0;
    let warnedAt: number | undefined;
    server.on('drop', () => {
      dropped++;
      const now = Date.now();
      if (warnedAt !== undefined && now - warnedAt < DROP_WARN_EVERY_MS) {
        return;
      }
      const fields = { provider: this.label, maxConnections, dropped };
      this.inListenContext(() => {
        log.warn('connections past maxConnections were closed', fields);
      });
      warnedAt = now;
      dropped = 0;
    });
  }

  /**
   * Answers what Node reports as a client error (`'clientError'`): a request past its limit gets
   * the 408 of `RequestTooSlowError` in the error shape of leyyo, logged once, where Node sent a
   * bare one (server-540); the other errors get Node's own answers (400, 431). The connection is
   * closed either way.
   */
  protected answerClientError(e: unknown, socket: Duplex): void {
    const code = (e as { code?: unknown } | null)?.code;
    const written = (socket as Duplex & { bytesWritten?: number }).bytesWritten ?? 0;
    if (!socket.writable || written > 0) {
      socket.destroy();
      return;
    }
    if (code !== 'ERR_HTTP_REQUEST_TIMEOUT') {
      const status =
        code === 'HPE_HEADER_OVERFLOW' ? 431 : code === 'HPE_CHUNK_EXTENSIONS_OVERFLOW' ? 413 : 400;
      socket.end(
        `HTTP/1.1 ${String(status)} ${STATUS_CODES[status] ?? ''}\r\nConnection: close\r\n\r\n`,
      );
      return;
    }
    // The answer object exists once the headers arrived: then the body was too slow, and the
    // warning and the 408 carry the request's correlation id and route (vs-nestjs, 2026-12-10).
    const response = (socket as Duplex & { _httpMessage?: ServerResponse | null })._httpMessage;
    const hasHeaders = response != null;
    const limitMs = hasHeaders ? this.timeouts.requestTimeoutMs : this.timeouts.headersTimeoutMs;
    const answer = (): void => {
      log.warn('a request did not arrive within its limit; answered 408 and closed', {
        provider: this.label,
        limitMs,
        part: hasHeaders ? 'body' : 'headers',
        remoteAddress: (socket as Duplex & { remoteAddress?: string }).remoteAddress,
      });
      socket.end(this._rawReply(this.finish(errorReply(new RequestTooSlowError({ limitMs })))));
    };
    if (hasHeaders) {
      this._inCallOf(response)(answer);
    } else {
      // No request yet, and the server listens outside every context (`listenOutside`): the
      // answer is made in the application's, so it carries its correlation id and never what
      // only a caller inside the platform gets (the services of an error).
      this.inListenContext(answer);
    }
  }

  /**
   * Starts a server listening outside every async context, so its connections and requests carry
   * none of the code that started it (common-1892), and keeps the context of this call (the
   * application's) for what the server says without a request (`inListenContext`). `listenOn`
   * uses it; a provider whose framework listens itself (Fastify) wraps that listen in it.
   */
  protected listenOutside<R>(listen: () => R): R {
    this._listenContext = AsyncLocalStorage.snapshot();
    return outsideContexts(listen);
  }

  /**
   * Runs `work` of an event of the server itself (a connection dropped, a failure, an upgrade that
   * failed) in the context the server was told to listen in: its log line carries the
   * application's context and correlation id, as the event itself fires outside every context
   * (`listenOutside`). A server that never listened through it runs `work` as it is.
   */
  protected inListenContext(work: () => void): void {
    if (this._listenContext === undefined) {
      work();
    } else {
      this._listenContext(work);
    }
  }

  /**
   * Runs `work` in a context of the request of `response`, as a call (kind `http`), with the
   * correlation id its client got (in the head already written) or sent, and the request's method
   * and path (`http.request.method`, `url.path`; the route template is the call's, not known here):
   * a log line about an answer that is no longer in its call (a cut, a slow body) is found by that
   * id. Without one the context makes its own.
   */
  private _inCallOf(response: ServerResponse): (work: () => void) => void {
    const request = response.req;
    const given = this._sentCorrelationOf(response) ?? correlation.fromHeaders(request.headers);
    return (work) => {
      const inContext = (): void => {
        httpCall.setAll({
          method: request.method ?? '',
          path: (request.url ?? '').split('?', 1)[0] ?? '',
        });
        work();
      };
      if (given === undefined) {
        asl.run('http', inContext);
      } else {
        asl.run('http', inContext, { correlationId: given });
      }
    };
  }

  /**
   * The correlation id in the head of `response`: set with `setHeader`, or written with
   * `writeHead(status, headers)`, which `getHeader` does not see (Node keeps that head only as the
   * text it sends, `_header`); `undefined` before the head or without the header.
   */
  private _sentCorrelationOf(response: ServerResponse): string | undefined {
    const header = correlation.header;
    if (header === undefined) {
      return undefined;
    }
    const set = response.getHeader(header);
    if (typeof set === 'string' && set !== '') {
      return set;
    }
    const head = (response as ServerResponse & { _header?: string | null })._header;
    if (typeof head !== 'string') {
      return undefined;
    }
    const name = header.toLowerCase();
    for (const line of head.split('\r\n')) {
      const colon = line.indexOf(':');
      if (colon > 0 && line.slice(0, colon).trim().toLowerCase() === name) {
        const value = line.slice(colon + 1).trim();
        return value === '' ? undefined : value;
      }
    }
    return undefined;
  }

  /** A whole HTTP/1.1 answer as bytes, for a socket that has no answer object. */
  private _rawReply(reply: HttpReply): Buffer {
    const payload = replyPayload(reply);
    const body =
      payload === undefined
        ? Buffer.alloc(0)
        : typeof payload.content === 'string'
          ? Buffer.from(payload.content, 'utf8')
          : Buffer.from(payload.content);
    const lines = [
      `HTTP/1.1 ${String(reply.status)} ${reply.statusText ?? STATUS_CODES[reply.status] ?? ''}`,
      'Connection: close',
      `Content-Length: ${String(body.length)}`,
    ];
    if (payload !== undefined) {
      lines.push(`Content-Type: ${payload.contentType}`);
    }
    for (const [name, value] of Object.entries(reply.headers)) {
      for (const one of typeof value === 'string' ? [value] : value) {
        lines.push(`${name}: ${one}`);
      }
    }
    return Buffer.concat([Buffer.from(`${lines.join('\r\n')}\r\n\r\n`, 'latin1'), body]);
  }

  /** A quarter of the smallest limit that is on, from 250 milliseconds to 30 seconds. */
  private _timeoutCheckOf(requestTimeoutMs: number, headersTimeoutMs: number): number {
    const limits = [requestTimeoutMs, headersTimeoutMs].filter((ms) => ms > 0);
    if (limits.length === 0) {
      return TIMEOUT_CHECK_MAX_MS;
    }
    const quarter = Math.ceil(Math.min(...limits) / 4);
    return Math.min(TIMEOUT_CHECK_MAX_MS, Math.max(TIMEOUT_CHECK_MIN_MS, quarter));
  }

  /**
   * Starts a `node:http` server on the provider's port and host and keeps a permanent `'error'`
   * listener on it once it listens: a failure of the listening server (an `accept` that runs out
   * of file descriptors, `EMFILE`) is logged, never an uncaught error that ends the process. A
   * failure to listen (a port in use) rejects instead. The providers on `node:http` listen
   * through it.
   */
  protected async listenOn(server: Server): Promise<void> {
    await this._listen(server, this.port);
    this.watchErrors(server);
    this.watchAnswers(server);
    await this.listenInternal();
  }

  /**
   * The internal port (app-2): `.http({ internalPort })`, else `SERVER_INTERNAL_PORT`
   * (`ServerConfig`); `undefined` when neither is set, and then one port serves every route. Read
   * when the routes are added, after the config is loaded.
   */
  get internalPort(): number | undefined {
    if (this._internalPort !== undefined) {
      return this._internalPort;
    }
    return config.isLoaded ? config.get(ServerConfig).internalPort : undefined;
  }

  /** Where the internal listener listens once it runs; `undefined` without one. */
  get internalAddress(): HttpAddress | undefined {
    const address = this._internalServer?.address();
    return typeof address === 'object' && address !== null
      ? { host: address.address, port: address.port }
      : undefined;
  }

  /**
   * Registers a route; an internal one (`HttpProviderRoute.isInternal`) on a server with an
   * internal port goes to the internal listener only, so the main port answers 404 for it.
   */
  override addRoute(route: HttpProviderRoute): void {
    if (this.servesApart(route)) {
      this._internalRouter.add(route);
      return;
    }
    super.addRoute(route);
  }

  /** An internal route on a server with an internal port. */
  override servesApart(route: HttpProviderRoute): boolean {
    return route.isInternal === true && this.internalPort !== undefined;
  }

  /**
   * Starts the internal listener, a `node:http` server of its own on the internal port and the
   * provider's host that serves only the internal routes, when there is an internal port and an
   * internal route; `listenOn` calls it, a provider whose framework listens itself (Fastify) calls
   * it after the listen.
   */
  protected async listenInternal(): Promise<void> {
    const port = this.internalPort;
    if (port === undefined || this._internalServer !== undefined || this._internalRouter.isEmpty) {
      return;
    }
    const server = createServer((request, response) => {
      void this.serveGuarded(request, response, () =>
        this.serveRouted(this._internalRouter, request, response),
      );
    });
    this.applyTimeouts(server);
    await this._listen(server, port);
    this.watchErrors(server);
    this._internalServer = server;
  }

  /**
   * Closes the internal listener; the providers call it after the main server closed, so the
   * readiness probe answers 503 on it while the main port drains. Its answers are quick (probes,
   * metrics), so its connections are closed at once.
   */
  protected async closeInternal(): Promise<void> {
    const server = this._internalServer;
    this._internalServer = undefined;
    if (!server?.listening) {
      return;
    }
    const closing = new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
    this.releaseSignals();
    server.closeAllConnections();
    await closing;
  }

  /**
   * Whether the request came over TLS: its socket is a `TLSSocket` that is encrypted (an HTTPS
   * server of `node:https`); a plain `node:http` socket is not (security-7).
   */
  protected isTlsOf(request: IncomingMessage): boolean {
    return (request.socket as { encrypted?: unknown }).encrypted === true;
  }

  /** Listens on a port of the provider's host; a failure to listen (a port in use) rejects. */
  private async _listen(server: Server, port: number): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      this.listenOutside(() =>
        server.listen(port, this.host, () => {
          server.off('error', reject);
          resolve();
        }),
      );
    });
  }

  /**
   * Adds the permanent `'error'` listener of a listening `node:http` server (see `listenOn`), once
   * per server; a provider whose framework listens itself (Fastify) calls it after the listen.
   */
  protected watchErrors(server: Server): void {
    if (this._watched.has(server)) {
      return;
    }
    this._watched.add(server);
    server.on('error', (e: unknown) => {
      this.inListenContext(() => {
        log.error('the http server failed', e, { provider: this.label });
      });
    });
  }

  /**
   * Follows the answers of a listening `node:http` server, once per server, so that a drain
   * (`drain`) closes each keep-alive connection as soon as its answer is sent: an answer not yet
   * started gets `Connection: close`, and a connection that goes idle when its answer ends is
   * closed. Without it a client keeping its connection open would hold the close for the whole
   * `drainTimeoutMs`. It also keeps the open connections, for the ones that never sent a byte
   * (`_closeUnused`). While the server runs, keep-alive is untouched. `listenOn` calls it; a
   * provider whose framework listens itself (Fastify) calls it after the listen.
   */
  protected watchAnswers(server: Server): void {
    if (this._answered.has(server)) {
      return;
    }
    this._answered.add(server);
    // One set of listeners per server, shared by all of its answers: no closure and no `once`
    // wrapper per answer (common-1892). An answer emits each of these events once.
    const onFinish = (response: ServerResponse): void => {
      this._disarmStall(response);
      if (this._isDraining) {
        server.closeIdleConnections();
      }
    };
    const onClose = (response: ServerResponse): void => {
      this._answers.delete(response);
      this._disarmStall(response);
    };
    const onPrefinish = (response: ServerResponse): void => {
      this._armStall(response);
    };
    function finished(this: ServerResponse): void {
      onFinish(this);
    }
    function gone(this: ServerResponse): void {
      onClose(this);
    }
    function ended(this: ServerResponse): void {
      onPrefinish(this);
    }
    server.on(
      server instanceof TlsServer ? 'secureConnection' : 'connection',
      (socket: Socket): void => {
        this._connections.set(socket, socket.bytesRead);
        socket.once('close', () => {
          this._connections.delete(socket);
        });
      },
    );
    // Before the framework's listener, so the header is set before any answer starts.
    server.prependListener('request', (_request: IncomingMessage, response: ServerResponse) => {
      if (this._isDraining) {
        response.setHeader('Connection', 'close');
      }
      this._answers.add(response);
      response.on('finish', finished);
      response.on('close', gone);
      if (this.streamWriteStallMs > 0) {
        response.on('prefinish', ended);
      }
    });
  }

  /**
   * Bounds an answer that is written in full but not taken by its client (server-539): from the
   * moment the answer ended (`'prefinish'`) until its last byte left (`'finish'`), at most
   * `streamWriteStallMs`; past it the socket is destroyed and one warning is logged. A stream is
   * bounded while it runs by `guardStall`; this covers what is left of it after its end too. An
   * answer whose bytes all went to the socket at its end has nothing left to hold: no timer
   * (common-1892; a timer per answer before).
   */
  private _armStall(response: ServerResponse): void {
    const socket = response.socket;
    if (response.writableFinished || socket === null || socket.writableLength === 0) {
      return;
    }
    const stallMs = this.streamWriteStallMs;
    const timer = setTimeout(() => {
      this._stalls.delete(response);
      if (response.writableFinished || response.socket === null || response.socket.destroyed) {
        return;
      }
      const held = response.socket;
      this._inCallOf(response)(() => {
        log.warn('an answer was cut, its client read nothing', {
          provider: this.label,
          streamWriteStallMs: stallMs,
          status: response.statusCode,
          bufferedBytes: held.writableLength,
        });
      });
      held.destroy();
    }, stallMs);
    timer.unref();
    this._stalls.set(response, timer);
  }

  /** Stops the stall timer of an answer whose last byte left. */
  private _disarmStall(response: ServerResponse): void {
    const timer = this._stalls.get(response);
    if (timer !== undefined) {
      clearTimeout(timer);
      this._stalls.delete(response);
    }
  }

  /**
   * Puts the raw paths (`addRawPath`) before the framework of a `node:http` server: a request
   * below one goes to its handler and never reaches the `'request'` listeners the server has at
   * this call (the framework's); every other request reaches them as before. A provider calls it
   * once, right after it made the server and before `applyTimeouts`, so the listeners added later
   * (the limits, the watch of the answers for a drain) still see every request. A target
   * `requestTarget` refuses is left to the framework, which answers it 400.
   */
  protected takeRawRequests(server: Server): void {
    if (this._rawTaken.has(server)) {
      return;
    }
    this._rawTaken.add(server);
    const listeners = server.listeners('request') as ((
      request: IncomingMessage,
      response: ServerResponse,
    ) => void)[];
    server.removeAllListeners('request');
    server.on('request', (request: IncomingMessage, response: ServerResponse) => {
      const raw = this._rawOf(request);
      if (raw === undefined) {
        for (const listener of listeners) {
          listener.call(server, request, response);
        }
        return;
      }
      // A handler that throws or rejects fails this request only, answered as every failure.
      void this.serveGuarded(request, response, async () => {
        await raw.handle(request, response);
      });
    });
  }

  /** The raw path of a request; none for a target that is refused, which the framework answers. */
  private _rawOf(request: IncomingMessage): HttpRawPath | undefined {
    const url = request.url ?? '/';
    const queryAt = url.indexOf('?');
    const found = this.rawPathOf(queryAt < 0 ? url : url.slice(0, queryAt));
    if (found === undefined) {
      return undefined;
    }
    try {
      requestTarget.check(url);
    } catch {
      return undefined;
    }
    return found;
  }

  /**
   * Passes an upgrade to the handler of its path; another path is answered with 404 and closed,
   * a target that is not a URL, or one `requestTarget` refuses, with 400. Providers on `node:http` call it from the server's
   * `upgrade` event.
   */
  protected upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    // Node adds no 'error' listener to the socket of an upgrade: a client that resets the
    // connection (ECONNRESET) would end the process. It stays when the socket is handed on; the
    // WebSocket libraries add their own.
    socket.on('error', () => {
      socket.destroy();
    });
    this._upgraded.add(socket);
    socket.once('close', () => {
      this._upgraded.delete(socket);
    });
    let path: string;
    try {
      requestTarget.check(request.url ?? '/');
      path = requestTarget.split(request.url ?? '/').path;
    } catch {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    const found = this.upgradeOf(path);
    if (found === undefined) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    // A handler that throws (a WebSocket library refusing the request, a bug of the area) fails
    // this upgrade only: logged, and the connection closed, never the process.
    try {
      found.handle(request, socket, head);
    } catch (e) {
      this.inListenContext(() => {
        log.error('an upgrade failed', e, { path });
      });
      if (!socket.destroyed) {
        socket.end(
          'HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
        );
      }
    }
  }

  /**
   * Serves one request of a server on `node:http` so that the client always gets an answer and
   * the process never sees an unhandled rejection: whatever `serve` throws (a target that is not
   * a URL, a header Node refuses to write, a file that cannot be read) is answered with its error
   * reply, 400 for the client's mistakes and 500 otherwise, with the security and CORS headers;
   * a 5xx is logged once here. An answer that had started already cannot change, so its
   * connection is closed. The providers on `node:http` serve every request through it.
   */
  protected async serveGuarded(
    request: IncomingMessage,
    response: ServerResponse,
    serve: () => Promise<void>,
  ): Promise<void> {
    try {
      await serve();
    } catch (e) {
      this.answerFailure(request, response, e);
    }
  }

  /**
   * Serves one request of `node:http` through Leyyo's own router (server-1): the providers that
   * route nothing themselves (`node:http`, Koa) answer with it. The target is checked
   * (`requestTarget`), a preflight and a request no route takes are answered without reading the
   * body, the body is read within the route's limits, and the reply is written to `response`
   * (`writeReply`). Run it inside `serveGuarded`, which answers what it throws.
   */
  protected async serveRouted(
    router: HttpRouter,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    // Before splitting it like `new URL`, which resolves `..` and backslashes and reads `//host`
    // as a host.
    requestTarget.check(request.url ?? '/');
    const url = requestTarget.split(request.url ?? '/');
    const method = request.method ?? 'GET';
    const ip = request.socket.remoteAddress;
    // Answers outside a route, each in a call context of its own (server-410); what they read of
    // the request is made only for them, never for a request a route takes (server-532).
    const outside = (): Parameters<typeof this.replyInCall>[0] => ({
      method,
      path: url.path,
      headers: request.headers,
      ...(ip === undefined ? {} : { ip }),
    });
    const preflight = this.preflight(method, request.headers);
    if (preflight !== undefined) {
      request.resume();
      this.writeReply(
        response,
        this.replyInCall(outside(), () => preflight),
      );
      return;
    }
    const found = router.match(method, url.path);
    if (found === undefined) {
      request.resume();
      // The internal listener knows only its own routes: anything else is not there (404), never
      // a static file or a 405 of the main port's routes.
      const reply =
        router === this._internalRouter
          ? this.replyInCall(outside(), () =>
              this.finish(
                errorReply(new RouteNotFoundError({ method, path: url.path })),
                request.headers.origin,
              ),
            )
          : await this.unmatchedReply(method, url.path, this.headersOf(request.headers), ip);
      this.writeReply(response, reply);
      return;
    }
    const headers = this.headersOf(request.headers);
    let read: ReadBody;
    try {
      read = await readBody(request, headers, this.bodyLimitsOf(found.route));
    } catch (e) {
      this.writeReply(
        response,
        this.replyInCall(outside(), () =>
          this.finish(errorReply(BaseError.cast(e)), request.headers.origin),
        ),
      );
      return;
    }
    let answer: HttpReply;
    try {
      answer = await found.route.handle({
        method: found.route.method,
        path: url.path,
        params: found.params,
        query: parseQuery(url.search),
        headers,
        body: read.body,
        ...(read.raw === undefined ? {} : { rawBody: read.raw }),
        ...(read.stream === undefined ? {} : { bodyStream: read.stream }),
        files: read.files,
        signal: this.signalOf(response),
        ...(ip === undefined ? {} : { ip, peer: ip }),
        isTls: this.isTlsOf(request),
      });
    } catch (e) {
      answer = errorReply(BaseError.cast(e));
    }
    this.writeReply(response, this.finish(answer, request.headers.origin));
  }

  /** The `node:http` request and response of a `Request` that `serveFetch` made. */
  private readonly _nodeCalls = new WeakMap<
    Request,
    { readonly request: IncomingMessage; readonly response: ServerResponse }
  >();

  /**
   * Serves one request of `node:http` through a framework that takes a standard `Request` (Hono,
   * Elysia) (server-2, server-3): the target is checked first, as it came (`requestTarget`), then
   * `handle` gets a `Request` of the same method, path and headers, without the body, which stays
   * on the Node.js request for Leyyo to read within its route's limits. The framework's route that
   * hands the call to Leyyo finds the Node.js request and response by it (`nodeCallOf`) and serves
   * it with `serveRouted`; an answer of the framework itself (its own route or middleware) is
   * written when Leyyo wrote none. Run it inside `serveGuarded`.
   */
  protected async serveFetch(
    request: IncomingMessage,
    response: ServerResponse,
    handle: (fetchRequest: Request) => Promise<Response>,
  ): Promise<void> {
    requestTarget.check(request.url ?? '/');
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (value === undefined || name.startsWith(':')) {
        continue;
      }
      for (const one of typeof value === 'string' ? [value] : value) {
        headers.append(name, one);
      }
    }
    // The path as it came: `requestTarget` refused what `new URL` would resolve.
    const fetchRequest = new Request(`http://localhost${request.url ?? '/'}`, {
      method: request.method ?? 'GET',
      headers,
    });
    this._nodeCalls.set(fetchRequest, { request, response });
    const answer = await handle(fetchRequest);
    if (response.headersSent || response.writableEnded) {
      await answer.body?.cancel();
      return;
    }
    request.resume();
    const written: Record<string, string | string[]> = {};
    answer.headers.forEach((value, name) => {
      if (name !== 'set-cookie') {
        written[name] = value;
      }
    });
    const cookies = answer.headers.getSetCookie();
    if (cookies.length > 0) {
      written['set-cookie'] = cookies;
    }
    response.writeHead(answer.status, written);
    if (answer.body === null) {
      response.end();
      return;
    }
    // Awaited: a body that breaks (an upstream lost half way) fails this request only, never the
    // process, and a client that leaves cancels the body.
    await pipeline(Readable.fromWeb(answer.body as NodeReadableStream<Uint8Array>), response);
  }

  /**
   * The `node:http` request and response of a `Request` that `serveFetch` handed to the
   * framework; `undefined` for any other `Request`.
   */
  protected nodeCallOf(
    fetchRequest: Request,
  ): { readonly request: IncomingMessage; readonly response: ServerResponse } | undefined {
    return this._nodeCalls.get(fetchRequest);
  }

  /**
   * Writes a reply to a `node:http` response: a stream as it comes (`pipeStream`), else the whole
   * body with its length.
   */
  protected writeReply(response: ServerResponse, reply: HttpReply): void {
    if (reply.stream !== undefined) {
      try {
        response.writeHead(reply.status, {
          ...replyHeaders(reply),
          'Content-Type': reply.stream.contentType,
        });
      } catch (e) {
        abandonStream(reply.stream);
        throw e;
      }
      pipeStream(reply.stream, response);
      return;
    }
    if (reply.statusText !== undefined) {
      response.statusMessage = reply.statusText;
    }
    const payload = replyPayload(reply);
    if (payload === undefined) {
      response.writeHead(reply.status, replyHeaders(reply)).end();
      return;
    }
    // Bytes, never text: Node keeps a text answer that the client does not read three times (the
    // text, the text joined to the head, its bytes in the socket), bytes once (slow-client
    // finding of 2026-12-10, server-t530).
    const content =
      typeof payload.content === 'string' ? Buffer.from(payload.content, 'utf8') : payload.content;
    // One object for the head: the reply's headers are copied once (server-532).
    const headers = replyHeaders(reply);
    headers['Content-Type'] = payload.contentType;
    headers['Content-Length'] = String(content.byteLength);
    response.writeHead(reply.status, headers).end(content);
  }

  /**
   * How long a close waits for the running requests: `drainTimeoutMs`, or less when the caller
   * gives the close less time (`HttpCloseOptions.timeoutMs`), keeping a margin to cut the
   * connections within it.
   */
  protected drainMsOf(options: HttpCloseOptions = {}): number {
    const { timeoutMs } = options;
    if (timeoutMs === undefined || !Number.isFinite(timeoutMs)) {
      return this.drainTimeoutMs;
    }
    const margin = Math.min(CLOSE_MARGIN_MAX_MS, timeoutMs * CLOSE_MARGIN_SHARE);
    return Math.max(0, Math.min(this.drainTimeoutMs, timeoutMs - margin));
  }

  /**
   * Waits for `closing` (the server's close, which waits for the running requests and the
   * upgraded sockets); meanwhile each keep-alive connection closes once its answer is sent
   * (`watchAnswers`), and one that never sent a byte closes at once (`_closeUnused`). After
   * `drainMsOf(options)` it stops the open streams, calls `closeAll` (to
   * close every connection), cuts the upgraded sockets still open (a WebSocket server that has
   * not closed them yet) and waits for `closing` again. A provider's `close` runs through it.
   */
  protected async drain(
    closing: Promise<void>,
    closeAll: () => void,
    options?: HttpCloseOptions,
  ): Promise<void> {
    this._isDraining = true;
    for (const answer of this._answers) {
      if (!answer.headersSent) {
        answer.setHeader('Connection', 'close');
      }
    }
    this._closeUnused();
    try {
      await this._drainWithin(closing, closeAll, this.drainMsOf(options));
    } finally {
      this._isDraining = false;
    }
  }

  /**
   * Closes the connections that sent nothing since they came (a browser's preconnect, the pool of
   * a client, a port check): no request is lost with them. Before Node.js 26
   * `closeIdleConnections` does not count them as idle, and each would hold the close for the
   * whole `drainTimeoutMs`. A connection with a half-sent request keeps its time.
   */
  private _closeUnused(): void {
    for (const [socket, bytesAtStart] of this._connections) {
      if (socket.bytesRead === bytesAtStart) {
        socket.destroy();
      }
    }
  }

  private async _drainWithin(
    closing: Promise<void>,
    closeAll: () => void,
    waitMs: number,
  ): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<false>((resolve) => {
      timer = setTimeout(() => {
        resolve(false);
      }, waitMs);
    });
    try {
      if (await Promise.race([closing.then(() => true), deadline])) {
        return;
      }
    } finally {
      clearTimeout(timer);
    }
    this.stopStreams();
    this.releaseSignals();
    closeAll();
    for (const socket of this._upgraded) {
      socket.destroy();
    }
    this._upgraded.clear();
    await closing;
  }
}
