import { Elysia, type AnyElysia, type ElysiaConfig } from 'elysia';
import { provider, type ProviderFactory } from '@leyyo/core';
import {
  functionEntry,
  HttpServerSetup,
  startFunction,
  type HttpServerSetupOptions,
} from '@leyyo/server';
import { FetchServerProvider, type FetchHandler, type FetchOptions } from '@leyyo/server-fetch';

/** Options of `.elysia(...)`. */
export interface ElysiaOptions extends FetchOptions {
  /**
   * The config of the Elysia application (`new Elysia(config)`): `name`, `seed`, `cookie`, ...;
   * the prefix of Leyyo's paths is `.http({ contextPath })`.
   */
  readonly app?: Omit<ElysiaConfig<string>, 'prefix'>;
}

/** Options an Elysia server setup collects. */
export interface ElysiaSetupOptions extends HttpServerSetupOptions {
  readonly elysia?: ElysiaOptions;
}

/** The setup of `ElysiaProvider`. */
export class ElysiaSetup extends HttpServerSetup<ElysiaProvider, ElysiaSetupOptions> {
  /** The Elysia server's own options. */
  elysia(options: ElysiaOptions): this {
    return this.set('elysia', options);
  }
}

/** What Elysia hands a handler of the server it runs on (Bun's `Server`). */
interface ServerLike {
  requestIP?(request: Request): { readonly address: string } | null;
}

/**
 * The address that connected, as the server Elysia runs on tells it (`server.requestIP` of Bun);
 * none elsewhere (the web-standard adapter on Node.js has no server).
 */
function serverPeerOf(request: Request, env: unknown): string | undefined {
  return (env as ServerLike | null | undefined)?.requestIP?.(request)?.address;
}

/**
 * Serves the routes of `@leyyo/server` with Elysia: `ElysiaProvider.create().elysia({ ... })
 * .http({ contextPath }).attach()`; `native` is the Elysia application. Leyyo's routes are one
 * route of Elysia (`*`, its body left unparsed), matched by Leyyo's own router, so the routes match
 * alike on every provider; Elysia's own plugins, hooks and routes go on an application of yours
 * that uses this one after them (`app.use(provider.native)`), handed to the platform as
 * `ElysiaProvider.handler(app)`. A request is turned into a Leyyo call as on `@leyyo/server-fetch`.
 * There is no port: the platform calls the handler (`Bun.serve({ fetch })`, `Deno.serve`, ...);
 * on Bun the peer is the server's `requestIP` unless `.elysia({ peerOf })` says otherwise.
 */
export class ElysiaProvider extends FetchServerProvider<AnyElysia> {
  readonly native: AnyElysia;

  /** The setup of an Elysia server: `.elysia(...)`, `.http(...)`, `.attach()`. */
  static create(name?: string): ElysiaSetup {
    const factory: ProviderFactory<ElysiaProvider, ElysiaSetupOptions> = (o, n) =>
      new ElysiaProvider(n, o);
    return new ElysiaSetup(name, factory);
  }

  /**
   * The platform's handler: starts the application on the first call, then answers every request
   * with the Elysia application, or with `app` when Leyyo's is used by an application of yours.
   */
  static handler(app?: { handle(request: Request): Promise<Response> }): FetchHandler {
    functionEntry.useAssets();
    return async (request) => {
      await startFunction();
      return (app ?? provider.get(ElysiaProvider).native).handle(request);
    };
  }

  protected constructor(name: string | undefined, options: Readonly<ElysiaSetupOptions>) {
    const { app, ...fetch } = options.elysia ?? {};
    super('elysia', name, options.http, { peerOf: serverPeerOf, ...fetch });
    this.native = new Elysia(app).all('*', ({ request, server }) => this.fetch(request, server), {
      // Leyyo reads the body itself, within the limits of the route it finds.
      parse: 'none',
    });
  }
}
