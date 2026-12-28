import {
  app,
  type Cookie,
  type HttpFunctionOptions,
  type HttpRequest,
  type HttpResponseInit,
  type InvocationContext,
} from '@azure/functions';
import { BaseError, config, correlation, provider, type ProviderFactory } from '@leyyo/core';
import {
  errorReply,
  functionEntry,
  HttpFunctionProvider,
  HttpServerSetup,
  parseQuery,
  platformPeer,
  replyPayload,
  startFunction,
  type HttpReply,
  type HttpServerSetupOptions,
} from '@leyyo/server';
import { AzureFunctionsConfig } from './config/functions.config.ts';
import { parseSetCookie } from 'cookie';

/** Options of `.functions(...)`. */
export interface AzureFunctionsOptions {
  /** The invocation id is the correlation id of a request without one; true by default. */
  readonly correlateInvocationId?: boolean;
  /**
   * How long a call waits, before Azure Functions gets its answer, for the work it deferred (`asl.defer`):
   * the platform has no `waitUntil`. `SERVER_AZURE_SETTLE_MS` when left out, else 2 seconds; `0` waits for
   * nothing.
   */
  readonly settleMs?: number;
}

/** Options an Azure Functions server setup collects. */
export interface AzureFunctionsSetupOptions extends HttpServerSetupOptions {
  readonly functions?: AzureFunctionsOptions;
}

/** Options of `AzureFunctionsProvider.register(...)`, Azure's own. */
export type AzureRegisterOptions = Partial<Pick<HttpFunctionOptions, 'authLevel'>>;

/** The setup of `AzureFunctionsProvider`. */
export class AzureFunctionsSetup extends HttpServerSetup<
  AzureFunctionsProvider,
  AzureFunctionsSetupOptions
> {
  /** The function app's own options. */
  functions(options: AzureFunctionsOptions): this {
    return this.set('functions', options);
  }
}

/** The name of the catch-all route parameter; the path comes from it, not from the URL. */
const PATH_PARAM = 'path';

const SAME_SITE: Readonly<Record<string, Cookie['sameSite']>> = {
  strict: 'Strict',
  lax: 'Lax',
  none: 'None',
};

/** Header names in lower case; several values of one header joined with `, `. */
function headersOf(request: HttpRequest): Record<string, string> {
  return Object.fromEntries(request.headers);
}

/** A `Set-Cookie` value as Azure takes it: Azure writes each cookie itself. */
function cookieOf(header: string): Cookie {
  const parsed = parseSetCookie(header);
  const sameSite =
    typeof parsed.sameSite === 'string'
      ? SAME_SITE[parsed.sameSite.toLowerCase()]
      : parsed.sameSite === true
        ? 'Strict'
        : undefined;
  return {
    name: parsed.name,
    value: parsed.value ?? '',
    ...(parsed.domain === undefined ? {} : { domain: parsed.domain }),
    ...(parsed.path === undefined ? {} : { path: parsed.path }),
    ...(parsed.expires === undefined ? {} : { expires: parsed.expires }),
    ...(parsed.maxAge === undefined ? {} : { maxAge: parsed.maxAge }),
    ...(parsed.secure === true ? { secure: true } : {}),
    ...(parsed.httpOnly === true ? { httpOnly: true } : {}),
    ...(sameSite === undefined ? {} : { sameSite }),
  };
}

/**
 * Serves the routes of `@leyyo/server` on Azure Functions (the v4 programming model). There is no
 * port; the entry module attaches the provider and registers one HTTP function for every route:
 *
 * ```ts
 * AzureFunctionsProvider.create().http({ contextPath: 'orders-api' }).attach();
 * AzureFunctionsProvider.register();
 * ```
 *
 * The function takes every method and every path (`{*path}`), so `routePrefix` of `host.json`
 * only moves the URL; the routes match the path below it. The first call starts the application
 * (its cold start). Work a call defers (`asl.defer`) is waited for before the answer
 * (`settleMs`), as nothing keeps it going after the function returned.
 */
export class AzureFunctionsProvider extends HttpFunctionProvider {
  readonly native = undefined;
  private readonly _correlateInvocationId: boolean;
  private readonly _settleMs: number | undefined;

  /** The setup of an Azure Functions server: `.functions(...)`, `.http(...)`, `.attach()`. */
  static create(name?: string): AzureFunctionsSetup {
    const factory: ProviderFactory<AzureFunctionsProvider, AzureFunctionsSetupOptions> = (o, n) =>
      new AzureFunctionsProvider(n, o);
    return new AzureFunctionsSetup(name, factory);
  }

  /**
   * The function's handler: starts the application on the first call, then answers every request
   * with the attached `AzureFunctionsProvider`.
   */
  static handler(): (
    request: HttpRequest,
    context: InvocationContext,
  ) => Promise<HttpResponseInit> {
    functionEntry.useAssets();
    return async (request, context) => {
      await startFunction();
      return provider.get(AzureFunctionsProvider).invoke(request, context);
    };
  }

  /**
   * Registers the HTTP function of the application with Azure: every method, every path,
   * anonymous unless `authLevel` says otherwise. Called once in the entry module.
   */
  static register(name = 'leyyo-http', options: AzureRegisterOptions = {}): void {
    app.http(name, {
      route: `{*${PATH_PARAM}}`,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'],
      authLevel: options.authLevel ?? 'anonymous',
      handler: AzureFunctionsProvider.handler(),
    });
  }

  protected constructor(name: string | undefined, options: Readonly<AzureFunctionsSetupOptions>) {
    super('azure-functions', name, options.http);
    this._correlateInvocationId = options.functions?.correlateInvocationId ?? true;
    this._settleMs = options.functions?.settleMs;
  }

  /**
   * How long a call waits for the work it deferred: the setup's `settleMs`, else
   * `SERVER_AZURE_SETTLE_MS`, else 2 seconds.
   */
  get settleMs(): number {
    return this._settleMs ?? (config.isLoaded ? config.get(AzureFunctionsConfig).settleMs : 2_000);
  }

  /**
   * Answers one request; the application must have started. Azure Functions has no `waitUntil`
   * and does not track work left after the handler returned, so before it answers it waits for the
   * work the call deferred (`asl.defer`), at most `settleMs`.
   */
  async invoke(request: HttpRequest, context?: InvocationContext): Promise<HttpResponseInit> {
    const headers = headersOf(request);
    const header = correlation.header;
    const invocationId = context?.invocationId;
    if (
      this._correlateInvocationId &&
      header !== undefined &&
      correlation.fromHeaders(headers) === undefined &&
      invocationId !== undefined
    ) {
      headers[header.toLowerCase()] = invocationId;
    }
    const deferred = this.deferredWork();
    let reply: HttpReply;
    try {
      // Azure hands over no socket; its front end appends the address it saw (with a port).
      const peer = platformPeer.lastForwarded(headers);
      reply = await deferred.run(() =>
        this.dispatch({
          method: request.method.toUpperCase(),
          path: `/${request.params[PATH_PARAM] ?? ''}`,
          query: parseQuery(new URL(request.url).search),
          headers,
          // Read as a stream once the route is known, so the route's limits stop a large body as
          // it comes, never after it was read (server-490).
          bodySource: this._bodyOf(request),
          ...(peer === undefined ? {} : { peer }),
          // The address the front end was asked for, with its scheme.
          isTls: new URL(request.url).protocol === 'https:',
          faas: invocationId === undefined ? {} : { invocationId },
        }),
      );
    } catch (e) {
      reply = this.finish(errorReply(BaseError.cast(e)), headers['origin']);
    }
    await deferred.settle(this.settleMs);
    return this._result(reply);
  }

  /** The body of a request as it comes; empty without one. */
  private _bodyOf(request: HttpRequest): AsyncIterable<Uint8Array> | Uint8Array {
    return (request.body as ReadableStream<Uint8Array> | null) ?? new Uint8Array();
  }

  private _result(reply: HttpReply): HttpResponseInit {
    const payload = replyPayload(reply);
    const headers: Record<string, string> = {};
    let cookies: Cookie[] = [];
    for (const [name, value] of Object.entries(reply.headers)) {
      if (name.toLowerCase() === 'set-cookie') {
        cookies = (typeof value === 'string' ? [value] : value).map(cookieOf);
      } else {
        headers[name] = typeof value === 'string' ? value : value.join(', ');
      }
    }
    if (payload !== undefined) {
      headers['Content-Type'] = payload.contentType;
    }
    return {
      status: reply.status,
      headers,
      ...(payload === undefined ? {} : { body: payload.content }),
      ...(cookies.length === 0 ? {} : { cookies }),
    };
  }
}
