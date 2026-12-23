import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Elysia, type ElysiaConfig } from 'elysia';
import { BaseError, DeveloperError, type ProviderFactory } from '@leyyo/core';
import {
  HttpRouter,
  HttpServerSetup,
  type HttpAddress,
  type HttpCloseOptions,
  type HttpProviderRoute,
  type HttpServerSetupOptions,
} from '@leyyo/server';
import { NodeHttpServerProvider } from '@leyyo/server/node';

/** Options of `.elysia(...)` of the Node.js server. */
export interface ElysiaNodeOptions {
  /**
   * The config of the Elysia application (`new Elysia(config)`): `name`, `seed`, `cookie`, ...;
   * the prefix of Leyyo's paths is `.http({ contextPath })`.
   */
  readonly app?: Omit<ElysiaConfig<string>, 'prefix'>;
}

/** Options an Elysia server on Node.js collects. */
export interface ElysiaNodeSetupOptions extends HttpServerSetupOptions {
  readonly elysia?: ElysiaNodeOptions;
}

/** The setup of `ElysiaNodeProvider`. */
export class ElysiaNodeSetup extends HttpServerSetup<ElysiaNodeProvider, ElysiaNodeSetupOptions> {
  /** The Elysia server's own options. */
  elysia(options: ElysiaNodeOptions): this {
    return this.set('elysia', options);
  }
}

/**
 * Serves the routes of `@leyyo/server` with Elysia on Node.js (server-3):
 * `ElysiaNodeProvider.create().elysia({ ... }).http({ port, contextPath }).attach()` listens on
 * `node:http` itself, with the timeouts, limits and drain of every provider on it; `native` is the
 * Elysia application. Elysia's hooks and routes the application adds to `native` run first; at
 * `listen` Leyyo's route (`*`) is added after them, and Leyyo's own router answers it as on
 * `@leyyo/server-node`, with the headers Elysia's hooks set before it (`set.headers`). The target
 * is checked as it came, before Elysia sees it; the body stays Leyyo's (Elysia's own routes get a
 * request without it). An error of Elysia's hooks gets Leyyo's error answer.
 */
export class ElysiaNodeProvider extends NodeHttpServerProvider<Elysia> {
  readonly native: Elysia;
  override readonly canUpgrade = true;
  private readonly _router = new HttpRouter();
  private _server: Server | undefined;
  /** Whether `listen` added Leyyo's route already. */
  private _isRouted = false;

  /** The setup of an Elysia server on Node.js: `.elysia(...)`, `.http(...)`, `.attach()`. */
  static create(name?: string): ElysiaNodeSetup {
    const factory: ProviderFactory<ElysiaNodeProvider, ElysiaNodeSetupOptions> = (o, n) =>
      new ElysiaNodeProvider(n, o);
    return new ElysiaNodeSetup(name, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<ElysiaNodeSetupOptions>) {
    super('elysia', name, options.http);
    // An error of Elysia's hooks reaches `serveGuarded`, which answers it as every failure.
    this.native = new Elysia(options.elysia?.app);
    this.native.onError(({ error }) => {
      throw BaseError.cast(error);
    });
  }

  /** Registers a route with Leyyo's router, after `addRoute` checked it. */
  protected mountRoute(route: HttpProviderRoute): void {
    this._router.add(route);
  }

  /** The `node:http` server while it listens; `undefined` before `listen` and after `close`. */
  get server(): Server | undefined {
    return this._server;
  }

  /**
   * Starts listening; the routes are added by then. The first call adds Leyyo's route to Elysia,
   * after the middleware and routes the application added to `native`.
   */
  async listen(): Promise<HttpAddress> {
    if (!this._isRouted) {
      this._isRouted = true;
      this.native.all(
        '*',
        async ({ request, set }) => {
          const call = this.nodeCallOf(request);
          if (call === undefined) {
            throw new DeveloperError(
              'leyyo.http.elysia.node-request',
              'ElysiaNodeProvider got a request its own server did not make',
              {
                hint: 'ElysiaNodeProvider serves the requests of its own node:http server only.',
                fix: 'Serve Bun and fetch platforms with ElysiaProvider of @leyyo/server-elysia.',
              },
            );
          }
          // The headers Elysia's hooks set before this route go with Leyyo's answer.
          for (const [header, value] of Object.entries(set.headers)) {
            if (typeof value === 'string' || typeof value === 'number') {
              call.response.setHeader(header, String(value));
            } else if (Array.isArray(value)) {
              call.response.setHeader(header, value.map(String));
            }
          }
          await this.serveGuarded(call.request, call.response, () =>
            this.serveRouted(this._router, call.request, call.response),
          );
          // Written already; `serveFetch` leaves this one unsent.
          return new Response(null);
        },
        // Leyyo reads the body itself, within the limits of the route it finds.
        { parse: 'none' },
      );
    }
    const server = createServer((req, res) => {
      void this.serveGuarded(req, res, () =>
        this.serveFetch(req, res, (request) => this.native.handle(request)),
      );
    });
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
}
