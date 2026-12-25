import { asl, BaseError, correlation, provider, type ProviderFactory } from '@leyyo/core';
import {
  abandonStream,
  ClientGoneError,
  errorReply,
  functionEntry,
  HttpFunctionProvider,
  HttpServerSetup,
  parseQuery,
  replyPayload,
  startFunction,
  type HttpReply,
  type HttpReplyStream,
  type HttpServerOptions,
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

/** What the end of a streamed answer tells the call: the client left, or the stream ended. */
interface StreamEnds {
  readonly onGone: () => void;
  readonly onDone: () => void;
}

/** Statuses whose answer has no body (RFC 9110 15.3.5, 15.4.5), which `Response` refuses one for. */
const NO_BODY = new Set([101, 103, 204, 205, 304]);

/**
 * Base of the providers that answer a standard `Request` with a `Response` (server-35): the
 * fetch server itself, and the frameworks and platforms built on it (Hono, Elysia, Cloudflare
 * Workers). It turns the request into a Leyyo call through the routes of `@leyyo/server` and the
 * reply into a `Response`, streaming what streams; a subclass gives its own `native`, its setup
 * and its platform's entry.
 */
export abstract class FetchServerProvider<N = undefined> extends HttpFunctionProvider<N> {
  protected override readonly shouldBufferStreams = false;
  private readonly _peerOf: FetchOptions['peerOf'];
  private readonly _settleMs: number;

  protected constructor(
    tech: string,
    name: string | undefined,
    http: HttpServerOptions | undefined,
    options: FetchOptions = {},
  ) {
    super(tech, name, http);
    this._peerOf = options.peerOf;
    this._settleMs = options.settleMs ?? 0;
  }

  /**
   * Answers one request; the application must have started. With the platform's `waitUntil` the
   * call's deferred work goes to it, else the answer waits for that work at most `settleMs`.
   */
  async fetch(request: Request, env?: unknown, context?: FetchContext): Promise<Response> {
    const waitUntil = context?.waitUntil?.bind(context);
    // Aborted with ClientGoneError when the client leaves before the answer is written whole.
    const gone = new AbortController();
    const onAbort = (): void => {
      gone.abort(new ClientGoneError());
    };
    const onDone = (): void => {
      request.signal.removeEventListener('abort', onAbort);
    };
    request.signal.addEventListener('abort', onAbort, { once: true });
    const answer = (): Promise<HttpReply> => this._answer(request, env, gone.signal);
    let reply: HttpReply;
    if (waitUntil !== undefined) {
      reply = await asl.run('http', answer, { waitUntil });
    } else if (this._settleMs > 0) {
      const deferred = this.deferredWork();
      reply = await deferred.run(answer);
      await deferred.settle(this._settleMs);
    } else {
      reply = await answer();
    }
    if (reply.stream === undefined) {
      // A whole answer is written: a client that leaves now leaves nothing unfinished.
      onDone();
    }
    try {
      return this._response(reply, { onGone: onAbort, onDone });
    } catch (e) {
      // A header `Headers` refuses (a handler's value outside Latin-1): the standard error answer.
      onDone();
      if (reply.stream !== undefined) {
        abandonStream(reply.stream);
      }
      const origin = request.headers.get('origin') ?? undefined;
      return this._response(this.finish(errorReply(BaseError.cast(e)), origin), {
        onGone: onAbort,
        onDone,
      });
    }
  }

  /**
   * The platform's id of the invocation (Cloudflare's `CF-Ray`), when a subclass knows it: the
   * call's `faasCall.invocationId`, and its correlation id when the request has none and
   * `correlatesInvocation` is set.
   */
  protected readonly invocationIdOf?: (request: Request, env: unknown) => string | undefined;

  /** Whether the invocation id is the correlation id of a request without one. */
  protected readonly correlatesInvocation: boolean = false;

  /** The reply of a request, an error included. */
  private async _answer(request: Request, env: unknown, signal: AbortSignal): Promise<HttpReply> {
    const headers = Object.fromEntries(request.headers);
    try {
      const url = new URL(request.url);
      const peer = this._peerOf?.(request, env);
      const invocationId = this.invocationIdOf?.(request, env);
      const header = correlation.header;
      if (
        invocationId !== undefined &&
        this.correlatesInvocation &&
        header !== undefined &&
        correlation.fromHeaders(headers) === undefined
      ) {
        headers[header.toLowerCase()] = invocationId;
      }
      return await this.dispatch({
        method: request.method.toUpperCase(),
        path: url.pathname,
        query: parseQuery(url.search),
        headers,
        // Read as a stream once the route is known, so the route's limits stop a large body as
        // it comes, never after it was read (server-490).
        bodySource: request.body ?? new Uint8Array(),
        ...(peer === undefined ? {} : { peer, ip: peer }),
        // The scheme of the address the runtime was asked for: the server's own TLS on Bun and
        // Deno, the client's to the edge on Cloudflare Workers.
        isTls: url.protocol === 'https:',
        ...(invocationId === undefined ? {} : { faas: { invocationId } }),
        signal,
      });
    } catch (e) {
      return this.finish(errorReply(BaseError.cast(e)), headers['origin']);
    }
  }

  /** The `Response` of a reply; a header of several values (`Set-Cookie`) goes once per value. */
  private _response(reply: HttpReply, ends: StreamEnds): Response {
    const headers = new Headers();
    for (const [name, value] of Object.entries(reply.headers)) {
      for (const one of typeof value === 'string' ? [value] : value) {
        headers.append(name, one);
      }
    }
    if (reply.stream !== undefined) {
      headers.set('Content-Type', reply.stream.contentType);
      return new Response(this._bodyOf(reply.stream, ends), { status: reply.status, headers });
    }
    const payload = replyPayload(reply);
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

  /**
   * The body stream of a streamed answer: a chunk is read when the platform asks for one, so a
   * slow client holds the handler's items back. A failure (an NDJSON stream throws it) aborts the
   * answer; a client that leaves stops the handler's items and aborts the call's signal.
   */
  private _bodyOf(stream: HttpReplyStream, ends: StreamEnds): ReadableStream<Uint8Array> {
    const iterator = stream.chunks[Symbol.asyncIterator]();
    const encoder = new TextEncoder();
    return new ReadableStream<Uint8Array>({
      async pull(controller): Promise<void> {
        try {
          const step = await iterator.next();
          if (step.done === true) {
            ends.onDone();
            controller.close();
          } else {
            controller.enqueue(
              typeof step.value === 'string' ? encoder.encode(step.value) : step.value,
            );
          }
        } catch (e) {
          ends.onDone();
          controller.error(e);
        }
      },
      async cancel(): Promise<void> {
        ends.onGone();
        stream.stop?.();
        await Promise.resolve(iterator.return?.()).catch(() => undefined);
      },
    });
  }
}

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
 * The first call starts the application (`lifecycle.startOnce()`). A streamed answer
 * (`@EventStream`, a file) goes out as it comes, as the body stream of the `Response`; the other
 * answers are whole. A platform's `waitUntil` keeps the work a call deferred going after the
 * answer.
 */
export class FetchProvider extends FetchServerProvider {
  readonly native = undefined;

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
    functionEntry.useAssets();
    return async (request, env, context) => {
      await startFunction();
      return provider.get(FetchProvider).fetch(request, env, context);
    };
  }

  protected constructor(name: string | undefined, options: Readonly<FetchSetupOptions>) {
    super('fetch', name, options.http, options.fetch);
  }
}
