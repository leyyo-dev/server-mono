import { http, type Request, type Response } from '@google-cloud/functions-framework';
import { BaseError, correlation, provider, type ProviderFactory } from '@leyyo/core';
import {
  errorReply,
  HttpFunctionProvider,
  HttpServerSetup,
  parseQuery,
  readBody,
  replyHeaders,
  replyPayload,
  startFunction,
  type HttpReply,
  type HttpServerSetupOptions,
} from '@leyyo/server';

/** Options of `.functions(...)`. */
export interface GoogleFunctionsOptions {
  /**
   * The Cloud Trace id (`traceparent`, `X-Cloud-Trace-Context`), else the execution id, is the
   * correlation id of a request without one; true by default.
   */
  readonly correlateTraceId?: boolean;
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

/** `00-<trace id>-<span id>-<flags>` of W3C trace context. */
const TRACEPARENT = /^[\da-f]{2}-([\da-f]{32})-[\da-f]{16}-[\da-f]{2}$/;
/** `<trace id>/<span id>;o=<flag>` of Google's own header. */
const CLOUD_TRACE = /^([\da-f]{32})\//;

/** Header names in lower case; several values of one header joined with `, `. */
function headersOf(req: Request): Record<string, string> {
  return Object.fromEntries(
    Object.entries(req.headers).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, Array.isArray(value) ? value.join(', ') : value]],
    ),
  );
}

/** The trace id of the request, else its execution id. */
function traceIdOf(req: Request, headers: Readonly<Record<string, string>>): string | undefined {
  return (
    TRACEPARENT.exec(headers['traceparent'] ?? '')?.[1] ??
    CLOUD_TRACE.exec(headers['x-cloud-trace-context'] ?? '')?.[1] ??
    req.executionId
  );
}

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
 * The framework reads the body; Leyyo reads it again from its raw bytes, within its own limits.
 * The first call starts the application (its cold start). A Cloud Run service (a container) needs
 * no provider of its own: `@leyyo/server-node` or any listening server runs there as it is.
 */
export class GoogleFunctionsProvider extends HttpFunctionProvider {
  readonly native = undefined;
  private readonly _correlateTraceId: boolean;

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
    return async (req, res) => {
      await startFunction();
      await provider.get(GoogleFunctionsProvider).invoke(req, res);
    };
  }

  /** Registers the HTTP function with the Functions Framework, under the deployment's target. */
  static register(name = 'leyyo-http'): void {
    http(name, GoogleFunctionsProvider.handler());
  }

  protected constructor(name: string | undefined, options: Readonly<GoogleFunctionsSetupOptions>) {
    super('google-functions', name, options.http);
    this._correlateTraceId = options.functions?.correlateTraceId ?? true;
  }

  /** Answers one request; the application must have started. */
  async invoke(req: Request, res: Response): Promise<void> {
    const headers = headersOf(req);
    const header = correlation.header;
    const traceId = this._correlateTraceId ? traceIdOf(req, headers) : undefined;
    if (
      header !== undefined &&
      traceId !== undefined &&
      correlation.fromHeaders(headers) === undefined
    ) {
      headers[header.toLowerCase()] = traceId;
    }
    let reply: HttpReply;
    try {
      const read = await readBody(new Uint8Array(req.rawBody ?? []), headers, this);
      const url = new URL(req.originalUrl, 'http://localhost');
      reply = await this.dispatch({
        method: req.method.toUpperCase(),
        path: url.pathname,
        query: parseQuery(url.search),
        headers,
        body: read.body,
        files: read.files,
        ...(req.ip === undefined ? {} : { ip: req.ip }),
        faas: req.executionId === undefined ? {} : { invocationId: req.executionId },
      });
    } catch (e) {
      reply = this.finish(errorReply(BaseError.cast(e)), headers['origin']);
    }
    res.status(reply.status);
    for (const [name, value] of Object.entries(replyHeaders(reply))) {
      res.setHeader(name, value);
    }
    const payload = replyPayload(reply);
    if (payload === undefined) {
      res.end();
    } else {
      res.setHeader('Content-Type', payload.contentType);
      res.send(
        typeof payload.content === 'string' ? payload.content : Buffer.from(payload.content),
      );
    }
  }
}
