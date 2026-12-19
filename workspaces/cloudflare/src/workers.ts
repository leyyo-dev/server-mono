import { provider, type ProviderFactory } from '@leyyo/core';
import {
  functionEntry,
  HttpServerSetup,
  startFunction,
  type HttpServerSetupOptions,
} from '@leyyo/server';
import { FetchServerProvider, type FetchHandler, type FetchOptions } from '@leyyo/server-fetch';

/** Options of `.workers(...)`. */
export interface CloudflareWorkersOptions {
  /**
   * The address that connected, for `HttpRequest.peer`: the `CF-Connecting-IP` header by default,
   * which Cloudflare writes for every request it hands to a Worker (a client cannot set it).
   * Give another one for a Worker that only other Workers call (a service binding), whose
   * requests carry the caller's headers.
   */
  readonly peerOf?: FetchOptions['peerOf'];
  /**
   * The ray id (`CF-Ray`, Cloudflare's id of the request) is the correlation id of a request
   * without one; true by default. It is the call's invocation id (`faasCall.invocationId`) either
   * way.
   */
  readonly correlateRayId?: boolean;
}

/** Options a Cloudflare Workers server setup collects. */
export interface CloudflareWorkersSetupOptions extends HttpServerSetupOptions {
  readonly workers?: CloudflareWorkersOptions;
}

/** The setup of `CloudflareWorkersProvider`. */
export class CloudflareWorkersSetup extends HttpServerSetup<
  CloudflareWorkersProvider,
  CloudflareWorkersSetupOptions
> {
  /** The Workers server's own options. */
  workers(options: CloudflareWorkersOptions): this {
    return this.set('workers', options);
  }
}

/** The address Cloudflare writes for the client of a request. */
function connectingIpOf(request: Request): string | undefined {
  return request.headers.get('cf-connecting-ip') ?? undefined;
}

/** The ray id Cloudflare gives a request (`CF-Ray`). */
function rayIdOf(request: Request): string | undefined {
  return request.headers.get('cf-ray') ?? undefined;
}

/**
 * Serves the routes of `@leyyo/server` on Cloudflare Workers (server-7): the Worker's `fetch`
 * handler turns a request into a Leyyo call as on `@leyyo/server-fetch`, and its answer, streamed
 * when it streams, into a `Response`.
 *
 * ```ts
 * CloudflareWorkersProvider.create().http({ contextPath: 'orders-api' }).attach();
 * export default { fetch: CloudflareWorkersProvider.handler() };
 * ```
 *
 * The peer is the `CF-Connecting-IP` header; the work a call defers (`asl.defer`) goes to the
 * Worker's `ctx.waitUntil`, so the answer never waits for it; the ray id (`CF-Ray`) is the
 * invocation id and, by default, the correlation id of a request without one. The Worker needs
 * `nodejs_compat`; its text bindings reach `config` through `process.env`
 * (`nodejs_compat_populate_process_env`), the others through `env` of `cloudflare:workers`.
 */
export class CloudflareWorkersProvider extends FetchServerProvider {
  readonly native = undefined;
  protected override readonly correlatesInvocation: boolean;
  /** The ray id Cloudflare gives the request (`CF-Ray`). */
  protected override readonly invocationIdOf = rayIdOf;

  /** The setup of a Workers server: `.workers(...)`, `.http(...)`, `.attach()`. */
  static create(name?: string): CloudflareWorkersSetup {
    const factory: ProviderFactory<CloudflareWorkersProvider, CloudflareWorkersSetupOptions> = (
      o,
      n,
    ) => new CloudflareWorkersProvider(n, o);
    return new CloudflareWorkersSetup(name, factory);
  }

  /**
   * The Worker's `fetch` handler: starts the application on the first call, then answers every
   * request with the attached `CloudflareWorkersProvider`.
   */
  static handler(): FetchHandler {
    functionEntry.useAssets();
    return async (request, env, context) => {
      await startFunction();
      return provider.get(CloudflareWorkersProvider).fetch(request, env, context);
    };
  }

  protected constructor(
    name: string | undefined,
    options: Readonly<CloudflareWorkersSetupOptions>,
  ) {
    super('cloudflare-workers', name, options.http, {
      peerOf: options.workers?.peerOf ?? connectingIpOf,
    });
    this.correlatesInvocation = options.workers?.correlateRayId ?? true;
  }
}
