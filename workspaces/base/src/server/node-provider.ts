import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { DeveloperError, logger } from '@leyyo/core';
import { requestTarget } from './request-target.ts';
import { type HttpCloseOptions, HttpServerProvider, type HttpServerOptions } from './provider.ts';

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
}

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
  /** The answers being written on a `node:http` server (`watchAnswers`), for `drain`. */
  private readonly _answers = new Set<ServerResponse>();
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
    };
    const { requestTimeoutMs, headersTimeoutMs } = this.timeouts;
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
    // Before the framework's listener, so the header is set before any answer starts.
    server.prependListener('request', (_request: IncomingMessage, response: ServerResponse) => {
      if (this._isDraining) {
        response.setHeader('Connection', 'close');
      }
      this._answers.add(response);
      response.once('finish', () => {
        if (this._isDraining) {
          server.closeIdleConnections();
        }
      });
      response.once('close', () => {
        this._answers.delete(response);
      });
    });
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
      path = new URL(request.url ?? '/', 'http://localhost').pathname;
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
