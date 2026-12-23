import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Hono } from 'hono';
import type { HonoOptions as HonoAppOptions } from 'hono/hono-base';
import { DeveloperError, type ProviderFactory } from '@leyyo/core';
import {
  HttpRouter,
  HttpServerSetup,
  type HttpAddress,
  type HttpCloseOptions,
  type HttpProviderRoute,
  type HttpServerSetupOptions,
} from '@leyyo/server';
import { NodeHttpServerProvider } from '@leyyo/server/node';

/** Options of `.hono(...)` of the Node.js server. */
export interface HonoNodeOptions {
  /** The options of the Hono application (`new Hono(options)`): `strict`, `router`, `getPath`. */
  readonly app?: HonoAppOptions<HonoNodeEnv>;
}

/** Options a Hono server on Node.js collects. */
export interface HonoNodeSetupOptions extends HttpServerSetupOptions {
  readonly hono?: HonoNodeOptions;
}

/** The setup of `HonoNodeProvider`. */
export class HonoNodeSetup extends HttpServerSetup<HonoNodeProvider, HonoNodeSetupOptions> {
  /** The Hono server's own options. */
  hono(options: HonoNodeOptions): this {
    return this.set('hono', options);
  }
}

/** The bindings of the Hono application on Node.js: none. */
interface HonoNodeEnv {
  Bindings: object;
}

/**
 * Serves the routes of `@leyyo/server` with Hono on Node.js (server-2): `HonoNodeProvider.create()
 * .hono({ ... }).http({ port, contextPath }).attach()` listens on `node:http` itself, with the
 * timeouts, limits and drain of every provider on it; `native` is the Hono application. Hono's
 * middleware and routes the application adds to `native` run first; at `listen` Leyyo's route
 * (`*`) is added after them, and Leyyo's own router answers it as on `@leyyo/server-node`, with
 * the headers Hono's middleware set before it. The target is checked as it came, before Hono
 * sees it; the body stays Leyyo's (Hono's middleware gets a request without it). An error of
 * Hono's middleware gets Leyyo's error answer.
 */
export class HonoNodeProvider extends NodeHttpServerProvider<Hono<HonoNodeEnv>> {
  readonly native: Hono<HonoNodeEnv>;
  override readonly canUpgrade = true;
  private readonly _router = new HttpRouter();
  private _server: Server | undefined;
  /** Whether `listen` added Leyyo's route already. */
  private _isRouted = false;

  /** The setup of a Hono server on Node.js: `.hono(...)`, `.http(...)`, `.attach()`. */
  static create(name?: string): HonoNodeSetup {
    const factory: ProviderFactory<HonoNodeProvider, HonoNodeSetupOptions> = (o, n) =>
      new HonoNodeProvider(n, o);
    return new HonoNodeSetup(name, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<HonoNodeSetupOptions>) {
    super('hono', name, options.http);
    this.native = new Hono<HonoNodeEnv>(options.hono?.app);
    // An error of Hono's middleware reaches `serveGuarded`, which answers it as every failure.
    this.native.onError((e) => {
      throw e;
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
   * Starts listening; the routes are added by then. The first call adds Leyyo's route to Hono,
   * after the middleware and routes the application added to `native`.
   */
  async listen(): Promise<HttpAddress> {
    if (!this._isRouted) {
      this._isRouted = true;
      this.native.all('*', async (c) => {
        const call = this.nodeCallOf(c.req.raw);
        if (call === undefined) {
          throw new DeveloperError(
            'leyyo.http.hono.node-request',
            'HonoNodeProvider got a request its own server did not make',
            {
              hint: 'HonoNodeProvider serves the requests of its own node:http server only.',
              fix: 'Serve fetch platforms with HonoProvider of @leyyo/server-hono.',
            },
          );
        }
        // The headers Hono's middleware set before this route go with Leyyo's answer.
        c.res.headers.forEach((value, header) => {
          if (header !== 'set-cookie') {
            call.response.setHeader(header, value);
          }
        });
        const cookies = c.res.headers.getSetCookie();
        if (cookies.length > 0) {
          call.response.setHeader('set-cookie', cookies);
        }
        await this.serveGuarded(call.request, call.response, () =>
          this.serveRouted(this._router, call.request, call.response),
        );
        // Written already; `serveFetch` leaves this one unsent.
        return new Response(null);
      });
    }
    const server = createServer((req, res) => {
      void this.serveGuarded(req, res, () =>
        this.serveFetch(req, res, async (request) => this.native.fetch(request)),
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
