import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { BaseError, type ProviderFactory } from '@leyyo/core';
import {
  errorReply,
  HttpRouter,
  HttpServerProvider,
  HttpServerSetup,
  parseQuery,
  readBody,
  RouteNotFoundError,
  pipeStream,
  replyHeaders,
  replyPayload,
  type HttpAddress,
  type HttpProviderRoute,
  type HttpReply,
  type HttpServerSetupOptions,
} from '@leyyo/server';

/** Options of `.node(...)`. */
export interface NodeHttpOptions {
  /** Milliseconds an idle keep-alive connection stays open; Node's default otherwise. */
  readonly keepAliveTimeoutMs?: number;
  /** Milliseconds a request may take to arrive in full; Node's default otherwise. */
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

function headersOf(req: IncomingMessage): Record<string, string> {
  return Object.fromEntries(
    Object.entries(req.headers).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, Array.isArray(value) ? value.join(', ') : value]],
    ),
  );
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
  res
    .writeHead(reply.status, { ...replyHeaders(reply), 'Content-Type': payload.contentType })
    .end(payload.content);
}

/**
 * Serves the routes of `@leyyo/server` with Node's own `node:http`: no framework, the smallest
 * footprint, for containers (Cloud Run, Container Apps, App Runner, Serverless Containers...).
 * `NodeHttpProvider.create().http({ port, contextPath }).attach()`; `native` is the `node:http`
 * server once it listens.
 */
export class NodeHttpProvider extends HttpServerProvider<Server> {
  readonly native: Server;
  override readonly supportsUpgrade = true;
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
      void this._serve(req, res);
    });
    this.native.on('upgrade', (req, socket, head) => {
      this.upgrade(req, socket, head);
    });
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
    await new Promise<void>((resolve, reject) => {
      this.native.once('error', reject);
      this.native.listen(this.port, this.host, () => {
        resolve();
      });
    });
    const address = this.native.address() as AddressInfo;
    return { host: address.address, port: address.port };
  }

  /** Stops taking requests and waits for the running ones. */
  async close(): Promise<void> {
    if (!this.native.listening) {
      return;
    }
    await new Promise<void>((resolve) => {
      this.native.close(() => {
        resolve();
      });
      this.native.closeIdleConnections();
    });
  }

  private async _serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const method = req.method ?? 'GET';
    const preflight = this.preflight(method, req.headers);
    if (preflight !== undefined) {
      req.resume();
      write(res, preflight);
      return;
    }
    const found = this._router.match(method, url.pathname);
    if (found === undefined) {
      req.resume();
      const file = await this.staticReply(method, url.pathname, headersOf(req));
      if (file !== undefined) {
        write(res, file);
        return;
      }
      write(
        res,
        this.finish(
          errorReply(new RouteNotFoundError({ method, path: url.pathname })),
          req.headers.origin,
        ),
      );
      return;
    }
    const headers = headersOf(req);
    let answer: HttpReply;
    try {
      const read = await readBody(req, headers, this);
      answer = await found.route.handle({
        method: found.route.method,
        path: url.pathname,
        params: found.params,
        query: parseQuery(url.search),
        headers,
        body: read.body,
        files: read.files,
        ...(req.socket.remoteAddress === undefined ? {} : { ip: req.socket.remoteAddress }),
      });
    } catch (e) {
      answer = errorReply(BaseError.cast(e));
    }
    write(res, this.finish(answer, req.headers.origin));
  }
}
