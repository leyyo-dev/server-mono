import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { STATUS_CODES } from 'node:http';
import { asl, correlation, DeveloperError, logger } from '@leyyo/core';
import { errorReply } from './errors.ts';
import { RequestTooSlowError } from './errors/request-too-slow.error.ts';
import { httpCall } from './http-call.ctx.ts';
import { requestTarget } from './request-target.ts';
import {
  type HttpCloseOptions,
  type HttpReply,
  HttpServerProvider,
  type HttpServerOptions,
  replyPayload,
} from './provider.ts';

/** How often a warning of connections past `maxConnections` comes at most. */
const DROP_WARN_EVERY_MS = 60_000;
const log = logger.named('leyyo.http.NodeHttpServerProvider');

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
  /**
   * The sockets of upgrades still open, cut when `close` runs out of time: Node's
   * `closeAllConnections` does not reach them, and the server's close waits for them.
   */
  private readonly _upgraded = new Set<Duplex>();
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
  /** The stall timers of the answers whose bytes wait in their socket (`_armStall`). */
  private readonly _stalls = new Map<ServerResponse, ReturnType<typeof setTimeout>>();
  /** Whether `drain` runs: an answer then closes its keep-alive connection. */
  private _isDraining = false;

  /**
   * Takes what every HTTP server takes, and the timeouts of `node:http`.
   * @throws {DeveloperError} those of `HttpServerProvider`, and `leyyo.http.headers-timeout`.
   */
  protected constructor(tech: string, name: string | undefined, options: HttpServerOptions = {}) {
    super(tech, name, options);
    this.timeouts = {
      requestTimeoutMs: this.requestTimeoutMs,
      headersTimeoutMs: options.headersTimeoutMs ?? 60_000,
      keepAliveTimeoutMs: options.keepAliveTimeoutMs ?? 72_000,
      timeoutCheckMs: 0,
      maxConnections: options.maxConnections,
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
          log.warn(
            'connections still sending headers past maxPendingHeadersPerAddress were closed',
            {
              provider: this.label,
              maxPendingHeadersPerAddress: max,
              refused,
            },
          );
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
      log.warn('connections past maxConnections were closed', {
        provider: this.label,
        maxConnections,
        dropped,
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
      answer();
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
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, this.host, () => {
        server.off('error', reject);
        resolve();
      });
    });
    this.watchErrors(server);
    this.watchAnswers(server);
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
      log.error('the http server failed', e, {
        provider: this.label,
      });
    });
  }

  /**
   * Follows the answers of a listening `node:http` server, once per server, so that a drain
   * (`drain`) closes each keep-alive connection as soon as its answer is sent: an answer not yet
   * started gets `Connection: close`, and a connection that goes idle when its answer ends is
   * closed. Without it a client keeping its connection open would hold the close for the whole
   * `drainTimeoutMs`. While the server runs, keep-alive is untouched. `listenOn` calls it; a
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
      log.error('an upgrade failed', e, { path });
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
   * (`watchAnswers`). After `drainMsOf(options)` it stops the open streams, calls `closeAll` (to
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
    try {
      await this._drainWithin(closing, closeAll, this.drainMsOf(options));
    } finally {
      this._isDraining = false;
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
    closeAll();
    for (const socket of this._upgraded) {
      socket.destroy();
    }
    this._upgraded.clear();
    await closing;
  }
}
