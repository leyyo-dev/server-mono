import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import Koa from 'koa';
import { logger, type ProviderFactory } from '@leyyo/core';
import {
  HttpRouter,
  HttpServerSetup,
  type HttpAddress,
  type HttpCloseOptions,
  type HttpProviderRoute,
  type HttpServerSetupOptions,
} from '@leyyo/server';
import { NodeHttpServerProvider } from '@leyyo/server/node';

const log = logger.named('leyyo.http.KoaProvider');

/** Options of `.koa(...)`: those of the Koa application (`new Koa(options)`). */
export type KoaOptions = NonNullable<
  ConstructorParameters<typeof Koa<Koa.DefaultState, Koa.DefaultContext>>[0]
>;

/** Options a Koa server setup collects. */
export interface KoaSetupOptions extends HttpServerSetupOptions {
  readonly koa?: KoaOptions;
}

/** The setup of `KoaProvider`. */
export class KoaSetup extends HttpServerSetup<KoaProvider, KoaSetupOptions> {
  /**
   * Koa's own options (`env`, `keys`, `proxy`, ...). `proxy` changes only `ctx.ip` of Koa's
   * middleware, never the peer of a Leyyo call; the client behind proxies is `@leyyo/caller-ip`'s.
   */
  koa(options: KoaOptions): this {
    return this.set('koa', options);
  }
}

/**
 * Serves the routes of `@leyyo/server` with Koa: `KoaProvider.create().koa({ ... })
 * .http({ port, contextPath }).attach()`; `native` is the Koa application. Koa has no router of
 * its own, so Leyyo's routes are matched by Leyyo's router, as on `@leyyo/server-node`, at the end
 * of Koa's middleware: the middleware the application adds to `native` (`native.use(...)`) runs
 * before it and may answer a request itself. Leyyo reads the bodies and writes the answers on the
 * Node.js response (`ctx.respond = false`), so no Koa body parser is needed. An error a Koa
 * middleware throws gets Leyyo's error answer, never Koa's text.
 */
export class KoaProvider extends NodeHttpServerProvider<Koa> {
  readonly native: Koa;
  override readonly canUpgrade = true;
  private readonly _router = new HttpRouter();
  private _server: Server | undefined;
  /** Whether `listen` appended Leyyo's middleware already. */
  private _isRouted = false;

  /** The setup of a Koa server: `.koa(...)`, `.http(...)`, `.attach()`. */
  static create(name?: string): KoaSetup {
    const factory: ProviderFactory<KoaProvider, KoaSetupOptions> = (o, n) => new KoaProvider(n, o);
    return new KoaSetup(name, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<KoaSetupOptions>) {
    super('koa', name, options.http);
    this.native = new Koa<Koa.DefaultState, Koa.DefaultContext>(options.koa);
    // What Koa reports after an answer (a client gone while a stream was written) is known
    // already; Koa's own handler would print it to stderr.
    this.native.on('error', (e: unknown) => {
      log.debug('koa reported an error after the answer', { error: e });
    });
    // The first middleware: an error of the middleware after it is answered as every failure.
    this.native.use(async (ctx, next) => {
      try {
        await next();
      } catch (e) {
        ctx.respond = false;
        this.answerFailure(ctx.req, ctx.res, e);
      }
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
   * Starts listening; the routes are added by then. The first call appends Leyyo's middleware,
   * after those the application added to `native`.
   */
  async listen(): Promise<HttpAddress> {
    if (!this._isRouted) {
      this._isRouted = true;
      this.native.use(async (ctx) => {
        // Leyyo writes the answer itself.
        ctx.respond = false;
        await this.serveGuarded(ctx.req, ctx.res, () =>
          this.serveRouted(this._router, ctx.req, ctx.res),
        );
      });
    }
    const callback = this.native.callback();
    // Koa handles a failure of its middleware itself (the first one answers it).
    const server = createServer((req, res) => {
      void callback(req, res);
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
