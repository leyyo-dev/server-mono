import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { BaseError, type ProviderFactory } from '@leyyo/core';
import {
  errorReply,
  HttpRouter,
  HttpServerSetup,
  parseQuery,
  readBody,
  requestTarget,
  replyHeaders,
  replyPayload,
  type HttpAddress,
  type HttpCloseOptions,
  type HttpProviderRoute,
  type HttpReply,
  type HttpServerSetupOptions,
  type ReadBody,
} from '@leyyo/server';
import { NodeHttpServerProvider, pipeStream } from '@leyyo/server/node';

/** Options of `.node(...)`. */
export interface NodeHttpOptions {
  /**
   * Milliseconds an idle keep-alive connection stays open; wins over `keepAliveTimeoutMs` of
   * `.http(...)` (72 seconds by default).
   */
  readonly keepAliveTimeoutMs?: number;
  /**
   * Milliseconds a request may take to arrive in full; wins over `requestTimeoutMs` of
   * `.http(...)` (300 seconds by default).
   */
  readonly requestTimeoutMs?: number;
}

/** Options a `node:http` server setup collects. */
export interface NodeHttpSetupOptions extends HttpServerSetupOptions {
  readonly node?: NodeHttpOptions;
}

/** The setup of `NodeHttpProvider`. */
export class NodeHttpSetup extends HttpServerSetup<NodeHttpProvider, NodeHttpSetupOptions> {
  /** The options of Node's HTTP server. */
  node(options: NodeHttpOptions): this {
    return this.set('node', options);
  }
}

function write(res: ServerResponse, reply: HttpReply): void {
  if (reply.stream !== undefined) {
    res.writeHead(reply.status, {
      ...replyHeaders(reply),
      'Content-Type': reply.stream.contentType,
    });
    pipeStream(reply.stream, res);
    return;
  }
  if (reply.statusText !== undefined) {
    res.statusMessage = reply.statusText;
  }
  const payload = replyPayload(reply);
  if (payload === undefined) {
    res.writeHead(reply.status, replyHeaders(reply)).end();
    return;
  }
  // Bytes, never text: Node keeps a text answer that the client does not read three times (the
  // text, the text joined to the head, its bytes in the socket), bytes once (slow-client
  // finding of 2026-12-10, server-t530).
  const content =
    typeof payload.content === 'string' ? Buffer.from(payload.content, 'utf8') : payload.content;
  res
    .writeHead(reply.status, {
      ...replyHeaders(reply),
      'Content-Type': payload.contentType,
      'Content-Length': String(content.byteLength),
    })
    .end(content);
}

/**
 * Serves the routes of `@leyyo/server` with Node's own `node:http`: no framework, the smallest
 * footprint, for containers (Cloud Run, Container Apps, App Runner, Serverless Containers...).
 * `NodeHttpProvider.create().http({ port, contextPath }).attach()`; `native` is the `node:http`
 * server once it listens.
 */
export class NodeHttpProvider extends NodeHttpServerProvider<Server> {
  readonly native: Server;
  override readonly canUpgrade = true;
  private readonly _router = new HttpRouter();

  /** The setup of a `node:http` server: `.node(...)`, `.http(...)`, `.attach()`. */
  static create(name?: string): NodeHttpSetup {
    const factory: ProviderFactory<NodeHttpProvider, NodeHttpSetupOptions> = (o, n) =>
      new NodeHttpProvider(n, o);
    return new NodeHttpSetup(name, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<NodeHttpSetupOptions>) {
    super('node', name, options.http);
    this.native = createServer((req, res) => {
      void this.serveGuarded(req, res, () => this._serve(req, res));
    });
    this.native.on('upgrade', (req, socket, head) => {
      this.upgrade(req, socket, head);
    });
    this.applyTimeouts(this.native);
    const { keepAliveTimeoutMs, requestTimeoutMs } = options.node ?? {};
    if (keepAliveTimeoutMs !== undefined) {
      this.native.keepAliveTimeout = keepAliveTimeoutMs;
    }
    if (requestTimeoutMs !== undefined) {
      this.native.requestTimeout = requestTimeoutMs;
    }
  }

  /** Registers a route with the framework, after `addRoute` checked it. */
  protected mountRoute(route: HttpProviderRoute): void {
    this._router.add(route);
  }

  /** Starts listening; the routes are registered by then. */
  async listen(): Promise<HttpAddress> {
    await this.listenOn(this.native);
    const address = this.native.address() as AddressInfo;
    return { host: address.address, port: address.port };
  }

  /**
   * Stops taking requests and waits for the running ones, at most `drainTimeoutMs`; a keep-alive
   * connection closes as soon as its answer is sent. Then it stops the open streams and closes
   * every connection.
   */
  async close(options?: HttpCloseOptions): Promise<void> {
    if (!this.native.listening) {
      return;
    }
    const closing = new Promise<void>((resolve) => {
      this.native.close(() => {
        resolve();
      });
    });
    this.native.closeIdleConnections();
    await this.drain(
      closing,
      () => {
        this.native.closeAllConnections();
      },
      options,
    );
  }

  private async _serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Before splitting it like `new URL`, which resolves `..` and backslashes and reads `//host`
    // as a host.
    requestTarget.check(req.url ?? '/');
    const url = requestTarget.split(req.url ?? '/');
    const method = req.method ?? 'GET';
    const ip = req.socket.remoteAddress;
    // Answers outside a route, each in a call context of its own (server-410).
    const outside = {
      method,
      path: url.path,
      headers: req.headers,
      ...(ip === undefined ? {} : { ip }),
    };
    const preflight = this.preflight(method, req.headers);
    if (preflight !== undefined) {
      req.resume();
      write(
        res,
        this.replyInCall(outside, () => preflight),
      );
      return;
    }
    const found = this._router.match(method, url.path);
    if (found === undefined) {
      req.resume();
      write(
        res,
        await this.unmatchedReply(
          method,
          url.path,
          this.headersOf(req.headers),
          req.socket.remoteAddress,
        ),
      );
      return;
    }
    const headers = this.headersOf(req.headers);
    let read: ReadBody;
    try {
      read = await readBody(req, headers, this.bodyLimitsOf(found.route));
    } catch (e) {
      write(
        res,
        this.replyInCall(outside, () =>
          this.finish(errorReply(BaseError.cast(e)), req.headers.origin),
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
        signal: this.signalOf(res),
        ...(req.socket.remoteAddress === undefined
          ? {}
          : { ip: req.socket.remoteAddress, peer: req.socket.remoteAddress }),
      });
    } catch (e) {
      answer = errorReply(BaseError.cast(e));
    }
    write(res, this.finish(answer, req.headers.origin));
  }
}
