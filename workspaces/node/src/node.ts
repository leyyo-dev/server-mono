import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ProviderFactory } from '@leyyo/core';
import {
  HttpRouter,
  HttpServerSetup,
  type HttpAddress,
  type HttpCloseOptions,
  type HttpProviderRoute,
  type HttpServerSetupOptions,
} from '@leyyo/server';
import { NodeHttpServerProvider } from '@leyyo/server/node';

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
      void this.serveGuarded(req, res, () => this.serveRouted(this._router, req, res));
    });
    this.takeRawRequests(this.native);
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
    await this.closeInternal();
  }
}
