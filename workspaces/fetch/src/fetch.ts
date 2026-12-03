import { asl, BaseError, provider, type ProviderFactory } from '@leyyo/core';
import {
  errorReply,
  HttpFunctionProvider,
  HttpServerSetup,
  parseQuery,
  readBody,
  replyPayload,
  startFunction,
  type HttpReply,
  type HttpServerSetupOptions,
} from '@leyyo/server';

/**
 * The context a fetch platform hands over with a request: Cloudflare Workers, Deno Deploy and
 * Vercel's edge functions give `waitUntil`; Bun, Deno and Node.js servers give none.
 */
export interface FetchContext {
  /** Keeps work going after the answer: the work a call defers (`asl.defer`) is handed to it. */
  waitUntil?(work: Promise<unknown>): void;
}

/** The handler of a fetch platform: `export default { fetch: FetchProvider.handler() }`. */
export type FetchHandler = (
  request: Request,
  env?: unknown,
  context?: FetchContext,
) => Promise<Response>;

/** Options of `.fetch(...)`. */
export interface FetchOptions {
  /**
   * The address that connected, for `HttpRequest.peer` (what `@leyyo/caller-ip` and the trusted
   * gateways read): a `Request` carries none, so the platform tells it (Bun:
   * `server.requestIP(request)?.address`, Deno: `info.remoteAddr.hostname`, Workers: the
   * `CF-Connecting-IP` header, which Cloudflare writes). Without it a request has no peer.
   */
  readonly peerOf?: (request: Request, env: unknown) => string | undefined;
  /**
   * How long a call without `waitUntil` waits, before it answers, for the work it deferred: for a
   * platform that freezes the process after the answer and gives no `waitUntil`. `0` by default:
   * a server that keeps running (Bun, Deno, Node.js) finishes that work on its own.
   */
  readonly settleMs?: number;
}

/** Options a fetch server setup collects. */
export interface FetchSetupOptions extends HttpServerSetupOptions {
  readonly fetch?: FetchOptions;
}

/** The setup of `FetchProvider`. */
export class FetchSetup extends HttpServerSetup<FetchProvider, FetchSetupOptions> {
  /** The fetch server's own options. */
  fetch(options: FetchOptions): this {
    return this.set('fetch', options);
  }
}

/** Statuses whose answer has no body (RFC 9110 15.3.5, 15.4.5), which `Response` refuses one for. */
const NO_BODY = new Set([101, 103, 204, 205, 304]);

/**
 * Serves the routes of `@leyyo/server` on any platform that hands a standard `Request` to a
 * function and takes a `Response` back (server-35): Bun (`Bun.serve`), Deno (`Deno.serve`),
 * Cloudflare Workers, Vercel and Netlify functions, and the `fetch` of frameworks built on it.
 * There is no port; the entry module attaches the provider and hands its handler to the platform:
 *
 * ```ts
 * FetchProvider.create().http({ contextPath: 'orders-api' }).attach();
 * export default { fetch: FetchProvider.handler() };
 * ```
 *
 * The first call starts the application (`lifecycle.startOnce()`). The answer is read to its end
 * before it is sent, like on every function platform (`@EventStream` routes are warned of). A
 * platform's `waitUntil` keeps the work a call deferred going after the answer.
 */
export class FetchProvider extends HttpFunctionProvider {
  readonly native = undefined;
  private readonly _peerOf: FetchOptions['peerOf'];
  private readonly _settleMs: number;

  /** The setup of a fetch server: `.fetch(...)`, `.http(...)`, `.attach()`. */
  static create(name?: string): FetchSetup {
    const factory: ProviderFactory<FetchProvider, FetchSetupOptions> = (o, n) =>
      new FetchProvider(n, o);
    return new FetchSetup(name, factory);
  }

  /**
   * The platform's handler: starts the application on the first call, then answers every request
   * with the attached `FetchProvider`.
   */
  static handler(): FetchHandler {
    return async (request, env, context) => {
      await startFunction();
      return provider.get(FetchProvider).fetch(request, env, context);
    };
  }

  protected constructor(name: string | undefined, options: Readonly<FetchSetupOptions>) {
    super('fetch', name, options.http);
    this._peerOf = options.fetch?.peerOf;
    this._settleMs = options.fetch?.settleMs ?? 0;
  }

  /**
   * Answers one request; the application must have started. With the platform's `waitUntil` the
   * call's deferred work goes to it, else the answer waits for that work at most `settleMs`.
   */
  async fetch(request: Request, env?: unknown, context?: FetchContext): Promise<Response> {
    const waitUntil = context?.waitUntil?.bind(context);
    const reply =
      waitUntil === undefined
        ? await this._answer(request, env)
        : await asl.run('http', () => this._answer(request, env), { waitUntil });
    if (waitUntil === undefined) {
      await this.settleDeferred(this._settleMs);
    }
    return this._response(reply);
  }

  /** The reply of a request, an error included. */
  private async _answer(request: Request, env: unknown): Promise<HttpReply> {
    const headers = Object.fromEntries(request.headers);
    try {
      // Read as a stream, so the limits stop a large body as it comes, never after it was read.
      const read = await readBody(request.body ?? new Uint8Array(), headers, this);
      const url = new URL(request.url);
      const peer = this._peerOf?.(request, env);
      return await this.dispatch({
        method: request.method.toUpperCase(),
        path: url.pathname,
        query: parseQuery(url.search),
        headers,
        body: read.body,
        ...(read.raw === undefined ? {} : { rawBody: read.raw }),
        files: read.files,
        ...(peer === undefined ? {} : { peer, ip: peer }),
      });
    } catch (e) {
      return this.finish(errorReply(BaseError.cast(e)), headers['origin']);
    }
  }

  /** The `Response` of a reply; a header of several values (`Set-Cookie`) goes once per value. */
  private _response(reply: HttpReply): Response {
    const payload = replyPayload(reply);
    const headers = new Headers();
    for (const [name, value] of Object.entries(reply.headers)) {
      for (const one of typeof value === 'string' ? [value] : value) {
        headers.append(name, one);
      }
    }
    if (payload !== undefined) {
      headers.set('Content-Type', payload.contentType);
    }
    const body =
      payload === undefined || NO_BODY.has(reply.status)
        ? null
        : typeof payload.content === 'string'
          ? payload.content
          : new Uint8Array(payload.content);
    return new Response(body, { status: reply.status, headers });
  }
}
