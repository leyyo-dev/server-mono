import { Hono, type Context } from 'hono';
import type { HonoOptions as HonoAppOptions } from 'hono/hono-base';
import { provider, type ProviderFactory } from '@leyyo/core';
import {
  functionEntry,
  HttpServerSetup,
  startFunction,
  type HttpServerSetupOptions,
} from '@leyyo/server';
import {
  FetchServerProvider,
  type FetchContext,
  type FetchHandler,
  type FetchOptions,
} from '@leyyo/server-fetch';

/** Options of `.hono(...)`. */
export interface HonoOptions extends FetchOptions {
  /** The options of the Hono application (`new Hono(options)`): `strict`, `router`, `getPath`. */
  readonly app?: HonoAppOptions<HonoEnv>;
}

/** Options a Hono server setup collects. */
export interface HonoSetupOptions extends HttpServerSetupOptions {
  readonly hono?: HonoOptions;
}

/** The setup of `HonoProvider`. */
export class HonoSetup extends HttpServerSetup<HonoProvider, HonoSetupOptions> {
  /** The Hono server's own options. */
  hono(options: HonoOptions): this {
    return this.set('hono', options);
  }
}

/** The bindings of the Hono application: whatever the platform hands over. */
interface HonoEnv {
  Bindings: object;
}

/** The `waitUntil` of the platform, when Hono has one (it throws when there is none). */
function contextOf(c: Context<HonoEnv>): FetchContext | undefined {
  try {
    return c.executionCtx;
  } catch {
    return undefined;
  }
}

/**
 * Serves the routes of `@leyyo/server` with Hono: `HonoProvider.create().hono({ ... })
 * .http({ contextPath }).attach()`; `native` is the Hono application. Leyyo's routes are one
 * route of Hono (`*`), matched by Leyyo's own router, so the routes match alike on every provider
 * (specificity, case, `HEAD`, 405 with `Allow`). Hono's own middleware and routes go on an
 * application of yours that mounts this one after them (`app.use(...)`,
 * `app.route('/', provider.native)`), handed to the platform as `HonoProvider.handler(app)`:
 * Leyyo's route takes every request that reaches it. A request is turned into a Leyyo call as on
 * `@leyyo/server-fetch`. There is no port: the platform calls `HonoProvider.handler()` (Bun,
 * Deno, Cloudflare Workers, Vercel, Netlify, ...).
 */
export class HonoProvider extends FetchServerProvider<Hono<HonoEnv>> {
  readonly native: Hono<HonoEnv>;

  /** The setup of a Hono server: `.hono(...)`, `.http(...)`, `.attach()`. */
  static create(name?: string): HonoSetup {
    const factory: ProviderFactory<HonoProvider, HonoSetupOptions> = (o, n) =>
      new HonoProvider(n, o);
    return new HonoSetup(name, factory);
  }

  /**
   * The platform's handler: starts the application on the first call, then answers every request
   * with the Hono application, or with `app` when Leyyo's is mounted into an application of yours.
   */
  static handler(app?: { fetch: Hono<HonoEnv>['fetch'] }): FetchHandler {
    functionEntry.useAssets();
    return async (request, env, context) => {
      await startFunction();
      const target = app ?? provider.get(HonoProvider).native;
      return target.fetch(request, env ?? {}, context as Parameters<Hono['fetch']>[2]);
    };
  }

  protected constructor(name: string | undefined, options: Readonly<HonoSetupOptions>) {
    const { app, ...fetch } = options.hono ?? {};
    super('hono', name, options.http, fetch);
    this.native = new Hono<HonoEnv>(app);
    this.native.all('*', (c) => this.fetch(c.req.raw, c.env, contextOf(c)));
  }
}
