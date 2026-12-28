import { http, type Request, type Response } from '@google-cloud/functions-framework';
import {
  BaseError,
  config,
  correlation,
  provider,
  tracing,
  type ProviderFactory,
} from '@leyyo/core';
import {
  errorReply,
  functionEntry,
  HttpFunctionProvider,
  HttpServerSetup,
  InvalidBodyError,
  parseQuery,
  platformPeer,
  requestTarget,
  replyHeaders,
  replyPayload,
  startFunction,
  type HttpReply,
  type HttpServerSetupOptions,
} from '@leyyo/server';
import { GoogleFunctionsConfig } from './config/functions.config.ts';
import { bodyParsers } from './body-parsers.ts';

/** Options of `.functions(...)`. */
export interface GoogleFunctionsOptions {
  /**
   * The trace id of the request, else the execution id, is the correlation id of a request without
   * one; true by default. The tracer of the application (`@leyyo/app-otel`) names the trace id
   * when it can; else it is read from `traceparent`, then `X-Cloud-Trace-Context`.
   */
  readonly correlateTraceId?: boolean;
  /**
   * How long a call waits, before the answer is written, for the work it deferred (`asl.defer`):
   * the platform has no `waitUntil`. `SERVER_GCP_SETTLE_MS` when left out, else 2 seconds; `0` waits for
   * nothing.
   */
  readonly settleMs?: number;
}

/** Options a Cloud Run functions server setup collects. */
export interface GoogleFunctionsSetupOptions extends HttpServerSetupOptions {
  readonly functions?: GoogleFunctionsOptions;
}

/** The setup of `GoogleFunctionsProvider`. */
export class GoogleFunctionsSetup extends HttpServerSetup<
  GoogleFunctionsProvider,
  GoogleFunctionsSetupOptions
> {
  /** The function's own options. */
  functions(options: GoogleFunctionsOptions): this {
    return this.set('functions', options);
  }
}

/**
 * `00-<trace id>-<span id>-<flags>` of W3C trace context: read here only without a tracer that
 * names the ids (`tracing.idsOf`).
 */
const TRACEPARENT = /^[\da-f]{2}-([\da-f]{32})-[\da-f]{16}-[\da-f]{2}$/;
/** `<trace id>/<span id>;o=<flag>` of Google's own header, which no W3C propagator reads. */
const CLOUD_TRACE = /^([\da-f]{32})\//;

/**
 * Serves the routes of `@leyyo/server` on Cloud Run functions (Cloud Functions 2nd gen) through
 * the Functions Framework. There is no port of its own; the entry module attaches the provider
 * and registers the function the deployment names as its target:
 *
 * ```ts
 * GoogleFunctionsProvider.create().http({ contextPath: 'orders-api' }).attach();
 * GoogleFunctionsProvider.register(); // gcloud functions deploy ... --entry-point leyyo-http
 * ```
 *
 * Leyyo reads the body itself from the request, within the route's limits; the framework's own
 * parsers, which take up to 1 GiB decompressed, are left out for this function (`bodyParsers`).
 * Behind a function of the application that calls `invoke` they still run, and Leyyo reads their
 * raw bytes.
 * The first call starts the application (its cold start). Work a call defers (`asl.defer`) is
 * waited for before the answer is written (`settleMs`), as the function gets no CPU after it. A
 * Cloud Run service (a container) needs
 * no provider of its own: `@leyyo/server-node` or any listening server runs there as it is.
 */
export class GoogleFunctionsProvider extends HttpFunctionProvider {
  readonly native = undefined;
  private readonly _correlateTraceId: boolean;
  private readonly _settleMs: number | undefined;

  /** The setup of a Cloud Run functions server: `.functions(...)`, `.http(...)`, `.attach()`. */
  static create(name?: string): GoogleFunctionsSetup {
    const factory: ProviderFactory<GoogleFunctionsProvider, GoogleFunctionsSetupOptions> = (o, n) =>
      new GoogleFunctionsProvider(n, o);
    return new GoogleFunctionsSetup(name, factory);
  }

  /**
   * The function's handler: starts the application on the first call, then answers every request
   * with the attached `GoogleFunctionsProvider`.
   */
  static handler(): (req: Request, res: Response) => Promise<void> {
    functionEntry.useAssets();
    const handler = async (req: Request, res: Response): Promise<void> => {
      await startFunction();
      await provider.get(GoogleFunctionsProvider).invoke(req, res);
    };
    bodyParsers.own(handler);
    return handler;
  }

  /** Registers the HTTP function with the Functions Framework, under the deployment's target. */
  static register(name = 'leyyo-http'): void {
    http(name, GoogleFunctionsProvider.handler());
  }

  protected constructor(name: string | undefined, options: Readonly<GoogleFunctionsSetupOptions>) {
    super('google-functions', name, options.http);
    // Before the framework builds its server: the entry module attaches first, then it starts.
    bodyParsers.install();
    this._correlateTraceId = options.functions?.correlateTraceId ?? true;
    this._settleMs = options.functions?.settleMs;
  }

  /**
   * How long a call waits for the work it deferred: the setup's `settleMs`, else
   * `SERVER_GCP_SETTLE_MS`, else 2 seconds.
   */
  get settleMs(): number {
    return this._settleMs ?? (config.isLoaded ? config.get(GoogleFunctionsConfig).settleMs : 2_000);
  }

  /**
   * The peer of a call: the entry Google's front end appends to `X-Forwarded-For` (the function's
   * socket is the front end's), never `req.ip`, which the Functions Framework's `trust proxy`
   * takes from the left-most entry, chosen by the client. Without the header (a local run of the
   * Functions Framework) the socket's address.
   */
  /**
   * Whether the call came over TLS: the scheme Google's front end writes to `X-Forwarded-Proto`
   * (the last entry, its own, as for the peer); without the front end (a local run) the socket's.
   */
  private _isTlsOf(req: Request, headers: Readonly<Record<string, string>>): boolean {
    const proto = headers['x-forwarded-proto'];
    return proto === undefined
      ? (req.socket as { encrypted?: unknown }).encrypted === true
      : proto.split(',').at(-1)?.trim().toLowerCase() === 'https';
  }

  /**
   * The trace id of the request, else its execution id. The tracer plugged into the core answers
   * first, with its own propagators (`tracing.idsOf`), so the correlation id is the trace id the
   * call's span gets. Without a tracer, or when it names none (or fails on the headers), the two
   * headers are read here: the correlation by trace id needs no `@leyyo/app-otel` (server-28).
   */
  private _traceIdOf(req: Request, headers: Readonly<Record<string, string>>): string | undefined {
    return (
      tracing.idsOf(headers)?.traceId ??
      TRACEPARENT.exec(headers['traceparent'] ?? '')?.[1] ??
      CLOUD_TRACE.exec(headers['x-cloud-trace-context'] ?? '')?.[1] ??
      req.executionId
    );
  }

  private _peerOf(req: Request, headers: Readonly<Record<string, string>>): { peer?: string } {
    const peer = platformPeer.lastForwarded(headers) ?? req.socket.remoteAddress;
    return peer === undefined ? {} : { peer };
  }

  /**
   * Answers one request; the application must have started. Cloud Run functions has no
   * `waitUntil` and gives no CPU to work left after the answer, so before the answer is written it
   * waits for the work the call deferred (`asl.defer`), at most `settleMs`.
   */
  async invoke(req: Request, res: Response): Promise<void> {
    const headers = this.headersOf(req.headers);
    const header = correlation.header;
    const traceId = this._correlateTraceId ? this._traceIdOf(req, headers) : undefined;
    if (
      header !== undefined &&
      traceId !== undefined &&
      correlation.fromHeaders(headers) === undefined
    ) {
      headers[header.toLowerCase()] = traceId;
    }
    const deferred = this.deferredWork();
    let reply: HttpReply;
    try {
      const bodySource = this._bodyOf(req);
      // Before `new URL`, which resolves dot segments and backslashes.
      requestTarget.check(req.originalUrl);
      const url = new URL(req.originalUrl, 'http://localhost');
      reply = await deferred.run(() =>
        this.dispatch({
          method: req.method.toUpperCase(),
          path: url.pathname,
          query: parseQuery(url.search),
          headers,
          // Read once the route is known, within its limits (server-490).
          bodySource,
          // The framework's parser decompressed what it kept; the stream it left is as it came.
          ...(req.rawBody === undefined ? {} : { isBodyDecoded: true }),
          ...(req.ip === undefined ? {} : { ip: req.ip }),
          ...this._peerOf(req, headers),
          isTls: this._isTlsOf(req, headers),
          faas: req.executionId === undefined ? {} : { invocationId: req.executionId },
        }),
      );
    } catch (e) {
      reply = this.finish(errorReply(BaseError.cast(e)), headers['origin']);
    }
    await deferred.settle(this.settleMs);
    try {
      this._write(res, reply);
    } catch (e) {
      // A header Node refuses to write (a handler's value with a line break): the standard error
      // answer, with none of the headers set so far; never the framework's crash answer, which
      // carries Node's message.
      this.answerFailure(req, res, e);
    }
  }

  /**
   * The body as the framework kept it (`rawBody`), else the request stream when no parser read it
   * (an unknown charset or content encoding, no media type).
   * @throws {InvalidBodyError} 400 when a parser read the body and lost it (broken compression).
   */
  private _bodyOf(req: Request): AsyncIterable<Uint8Array> | Uint8Array {
    if (req.rawBody !== undefined) {
      return new Uint8Array(req.rawBody);
    }
    if (bodyParsers.isLost(req)) {
      throw new InvalidBodyError();
    }
    return req.readableEnded ? new Uint8Array() : req;
  }

  /** Writes an answer to the Functions Framework's response. */
  private _write(res: Response, reply: HttpReply): void {
    res.status(reply.status);
    for (const [name, value] of Object.entries(replyHeaders(reply))) {
      res.setHeader(name, value);
    }
    const payload = replyPayload(reply);
    if (payload === undefined) {
      res.end();
    } else {
      res.setHeader('Content-Type', payload.contentType);
      // Bytes, never text: a text answer a client does not read is held three times by Node.
      res.send(
        typeof payload.content === 'string'
          ? Buffer.from(payload.content, 'utf8')
          : Buffer.from(payload.content),
      );
    }
  }
}
