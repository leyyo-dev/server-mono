import {
  BaseError,
  config,
  correlation,
  DeveloperError,
  provider,
  type ProviderFactory,
} from '@leyyo/core';
import {
  errorReply,
  functionEntry,
  HttpFunctionProvider,
  HttpServerSetup,
  InvalidPathError,
  parseQuery,
  platformPeer,
  startFunction,
  replyPayload,
  type HttpReply,
  type HttpServerSetupOptions,
} from '@leyyo/server';
import { AwsLambdaConfig } from './config/lambda.config.ts';

/** An API Gateway REST API (payload 1.0) or ALB event, as far as Leyyo reads it. */
export interface AwsRestEvent {
  readonly httpMethod: string;
  readonly path: string;
  readonly headers?: Readonly<Record<string, string | undefined>> | null;
  readonly multiValueHeaders?: Readonly<Record<string, readonly string[] | undefined>> | null;
  readonly queryStringParameters?: Readonly<Record<string, string | undefined>> | null;
  readonly multiValueQueryStringParameters?: Readonly<
    Record<string, readonly string[] | undefined>
  > | null;
  readonly body?: string | null;
  readonly isBase64Encoded?: boolean;
  readonly requestContext?: {
    readonly requestId?: string;
    readonly identity?: { readonly sourceIp?: string };
    /** Present in ALB events. */
    readonly elb?: { readonly targetGroupArn: string };
  };
}

/** An API Gateway HTTP API (payload 2.0) or function URL event, as far as Leyyo reads it. */
export interface AwsHttpEvent {
  readonly version: '2.0';
  readonly rawPath: string;
  readonly rawQueryString?: string;
  readonly headers?: Readonly<Record<string, string | undefined>>;
  readonly cookies?: readonly string[];
  readonly body?: string;
  readonly isBase64Encoded?: boolean;
  readonly requestContext: {
    readonly requestId?: string;
    readonly http: { readonly method: string; readonly sourceIp?: string };
  };
}

/** The HTTP events a Lambda function receives. */
export type AwsLambdaEvent = AwsRestEvent | AwsHttpEvent;

/** What a Lambda function answers an HTTP event with. */
export interface AwsLambdaResult {
  readonly statusCode: number;
  /** ALB only. */
  readonly statusDescription?: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** REST APIs with a header sent more than once (`Set-Cookie`), and ALB with multi-value headers on. */
  readonly multiValueHeaders?: Readonly<Record<string, readonly string[]>>;
  /** HTTP APIs and function URLs (payload 2.0): the `Set-Cookie` values. */
  readonly cookies?: readonly string[];
  readonly body: string;
  readonly isBase64Encoded: boolean;
}

/** The part of the Lambda context Leyyo reads. */
export interface AwsLambdaContext {
  readonly awsRequestId?: string;
  /** The milliseconds the invocation has left before its timeout. */
  getRemainingTimeInMillis?(): number;
}

/** Options of `.lambda(...)`. */
export interface AwsLambdaOptions {
  /** The Lambda request id is the correlation id of a request without one; true by default. */
  readonly correlateRequestId?: boolean;
  /**
   * How long a call waits, before Lambda gets its answer, for the work it deferred (`asl.defer`):
   * Lambda freezes the environment once the handler returned. `SERVER_AWS_SETTLE_MS` when left
   * out, else 2 seconds; `0` waits for nothing.
   */
  readonly settleMs?: number;
}

/**
 * A trigger of the function that is not HTTP, as `@leyyo/broker-aws` gives one
 * (`lambdaSqs.trigger()`): whether it takes an event, and its handling.
 */
export interface AwsLambdaTrigger {
  /** Whether the event is this trigger's. */
  matches(event: unknown): boolean;
  /** Handles the event, after the application started; its answer goes back to Lambda. */
  handle(event: unknown): Promise<unknown>;
}

/** Options of `AwsLambdaProvider.handler(...)`. */
export interface AwsLambdaHandlerOptions {
  /** The triggers of the events that are not HTTP, asked in their order. */
  readonly triggers?: readonly AwsLambdaTrigger[];
}

/** Options an AWS Lambda server setup collects. */
export interface AwsLambdaSetupOptions extends HttpServerSetupOptions {
  readonly lambda?: AwsLambdaOptions;
}

/** The setup of `AwsLambdaProvider`. */
export class AwsLambdaSetup extends HttpServerSetup<AwsLambdaProvider, AwsLambdaSetupOptions> {
  /** The Lambda's own options. */
  lambda(options: AwsLambdaOptions): this {
    return this.set('lambda', options);
  }
}

const STATUS_TEXT: Readonly<Record<number, string>> = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  204: 'No Content',
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  413: 'Content Too Large',
  422: 'Unprocessable Content',
  500: 'Internal Server Error',
};

/** What a call keeps of the invocation's time for writing its answer when it waits for deferred work. */
const ANSWER_RESERVE_MS = 100;

const isHttpEvent = (event: AwsLambdaEvent): event is AwsHttpEvent => 'version' in event;

/** Whether an event is one of HTTP: an API Gateway, function URL or ALB event. */
const isLambdaHttpEvent = (event: unknown): boolean =>
  typeof event === 'object' &&
  event !== null &&
  (('version' in event && 'rawPath' in event) || ('httpMethod' in event && 'path' in event));

/**
 * Header names in lower case; several values of one header joined with `, `. A map, so a header
 * named `constructor` is one like any other; `__proto__` never arrives, as on every provider.
 */
function headersOf(event: AwsLambdaEvent): Record<string, string> {
  const out = new Map<string, string>();
  const add = (name: string, value: string | undefined): void => {
    const key = name.toLowerCase();
    if (value !== undefined && key !== '__proto__') {
      const known = out.get(key);
      out.set(key, known === undefined ? value : `${known}, ${value}`);
    }
  };
  if (isHttpEvent(event)) {
    Object.entries(event.headers ?? {}).forEach(([name, value]) => {
      add(name, value);
    });
    if (event.cookies !== undefined && event.cookies.length > 0) {
      out.set('cookie', event.cookies.join('; '));
    }
  } else if (event.multiValueHeaders !== undefined && event.multiValueHeaders !== null) {
    Object.entries(event.multiValueHeaders).forEach(([name, values]) => {
      (values ?? []).forEach((value) => {
        add(name, value);
      });
    });
  } else {
    Object.entries(event.headers ?? {}).forEach(([name, value]) => {
      add(name, value);
    });
  }
  return Object.fromEntries(out);
}

/**
 * A part of an ALB query, still URL-encoded; malformed percent-encoding is the client's mistake.
 * @throws {InvalidPathError} 400 for a part that is not valid percent-encoding.
 */
function decodeQueryPart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch (e) {
    throw InvalidPathError.from(e);
  }
}

function queryOf(event: AwsLambdaEvent): Record<string, string | readonly string[]> {
  if (isHttpEvent(event)) {
    return parseQuery(event.rawQueryString ?? '');
  }
  // ALB sends the query as it came, still URL-encoded; API Gateway decodes it.
  const decode = event.requestContext?.elb === undefined ? (v: string) => v : decodeQueryPart;
  const multi = event.multiValueQueryStringParameters;
  if (multi !== undefined && multi !== null) {
    return Object.fromEntries(
      Object.entries(multi).flatMap(([key, values]) => {
        const list = (values ?? []).map(decode);
        return list.length === 0 ? [] : [[decode(key), list.length === 1 ? list[0] : list]];
      }),
    ) as Record<string, string | readonly string[]>;
  }
  return Object.fromEntries(
    Object.entries(event.queryStringParameters ?? {}).flatMap(([key, value]) =>
      value === undefined ? [] : [[decode(key), decode(value)]],
    ),
  );
}

/**
 * Serves the routes of `@leyyo/server` on AWS Lambda: API Gateway REST APIs (payload 1.0), HTTP
 * APIs and function URLs (payload 2.0) and Application Load Balancers. There is no port; the
 * entry module attaches the provider and exports its handler:
 *
 * ```ts
 * AwsLambdaProvider.create().http({ contextPath: 'orders-api' }).attach();
 * export const handler = AwsLambdaProvider.handler();
 * ```
 *
 * The first call starts the application (its cold start); shutdown hooks are not guaranteed to
 * run, as Lambda ends the environment without a signal. Work a call defers (`asl.defer`) is
 * waited for before the answer (`settleMs`), as Lambda freezes the environment after it.
 */
export class AwsLambdaProvider extends HttpFunctionProvider {
  readonly native = undefined;
  private readonly _correlateRequestId: boolean;
  private readonly _settleMs: number | undefined;

  /** The setup of a Lambda server: `.lambda(...)`, `.http(...)`, `.attach()`. */
  static create(name?: string): AwsLambdaSetup {
    const factory: ProviderFactory<AwsLambdaProvider, AwsLambdaSetupOptions> = (o, n) =>
      new AwsLambdaProvider(n, o);
    return new AwsLambdaSetup(name, factory);
  }

  /**
   * The function's handler: starts the application on the first call, then answers every HTTP
   * event with the attached `AwsLambdaProvider`. An event that is not HTTP goes to the first of
   * `triggers` that takes it (`lambdaSqs.trigger()` of `@leyyo/broker-aws`); an event none takes
   * fails the invocation.
   * @throws {DeveloperError} `leyyo.http.aws.unknown-event` for an event no trigger takes.
   */
  static handler(): (event: AwsLambdaEvent, context?: AwsLambdaContext) => Promise<AwsLambdaResult>;
  static handler(
    options: AwsLambdaHandlerOptions,
  ): (event: unknown, context?: AwsLambdaContext) => Promise<unknown>;
  static handler(
    options: AwsLambdaHandlerOptions = {},
  ):
    | ((event: AwsLambdaEvent, context?: AwsLambdaContext) => Promise<AwsLambdaResult>)
    | ((event: unknown, context?: AwsLambdaContext) => Promise<unknown>) {
    functionEntry.useAssets();
    const triggers = options.triggers ?? [];
    return async (event: unknown, context?: AwsLambdaContext): Promise<unknown> => {
      await startFunction();
      if (isLambdaHttpEvent(event)) {
        return provider.get(AwsLambdaProvider).invoke(event as AwsLambdaEvent, context);
      }
      const trigger = triggers.find((t) => t.matches(event));
      if (trigger === undefined) {
        throw new DeveloperError('leyyo.http.aws.unknown-event', 'No trigger takes the event', {
          triggers: triggers.length,
          hint: 'The handler answers HTTP events itself and hands any other event to the first trigger whose matches() takes it.',
          fix: 'Give the handler the trigger of the event source: AwsLambdaProvider.handler({ triggers: [lambdaSqs.trigger()] }).',
        });
      }
      // A trigger's answer is the platform's own (`{ batchItemFailures }` of SQS), not HTTP.
      return trigger.handle(event);
    };
  }

  protected constructor(name: string | undefined, options: Readonly<AwsLambdaSetupOptions>) {
    super('aws-lambda', name, options.http);
    this._correlateRequestId = options.lambda?.correlateRequestId ?? true;
    this._settleMs = options.lambda?.settleMs;
  }

  /**
   * How long a call waits for the work it deferred: the setup's `settleMs`, else
   * `SERVER_AWS_SETTLE_MS`, else 2 seconds.
   */
  get settleMs(): number {
    return this._settleMs ?? (config.isLoaded ? config.get(AwsLambdaConfig).settleMs : 2_000);
  }

  /**
   * Answers one HTTP event; the application must have started. Lambda has no `waitUntil` and
   * freezes the environment once the handler returned, so before it answers it waits for the work
   * the call deferred (`asl.defer`), at most `settleMs` and never past the invocation's time.
   */
  async invoke(event: AwsLambdaEvent, context?: AwsLambdaContext): Promise<AwsLambdaResult> {
    const headers = headersOf(event);
    const requestId = context?.awsRequestId ?? event.requestContext?.requestId;
    const header = correlation.header;
    if (
      this._correlateRequestId &&
      header !== undefined &&
      correlation.fromHeaders(headers) === undefined &&
      requestId !== undefined
    ) {
      headers[header.toLowerCase()] = requestId;
    }
    const raw = event.body ?? '';
    const bytes =
      event.isBase64Encoded === true ? Buffer.from(raw, 'base64') : Buffer.from(raw, 'utf8');
    const deferred = this.deferredWork();
    let reply: HttpReply;
    try {
      const http = isHttpEvent(event) ? event.requestContext.http : undefined;
      const ip =
        http?.sourceIp ??
        (isHttpEvent(event) ? undefined : event.requestContext?.identity?.sourceIp);
      // API Gateway's `sourceIp` is the address that connected to it, its own; an Application
      // Load Balancer has none in the event and appends that address to X-Forwarded-For.
      const peer =
        ip ??
        (!isHttpEvent(event) && event.requestContext?.elb !== undefined
          ? platformPeer.lastForwarded(headers)
          : undefined);
      reply = await deferred.run(() =>
        this.dispatch({
          method: (http?.method ?? (event as AwsRestEvent).httpMethod).toUpperCase(),
          path: isHttpEvent(event) ? event.rawPath : event.path,
          query: queryOf(event),
          headers,
          // Read once the route is known, within its limits (server-490).
          bodySource: new Uint8Array(bytes),
          ...(ip === undefined ? {} : { ip }),
          ...(peer === undefined ? {} : { peer }),
          // API Gateway and function URLs take HTTPS only; an Application Load Balancer, which
          // can listen on plain HTTP, writes the scheme it took to X-Forwarded-Proto itself.
          isTls:
            !isHttpEvent(event) && event.requestContext?.elb !== undefined
              ? headers['x-forwarded-proto']?.split(',').at(-1)?.trim().toLowerCase() === 'https'
              : true,
          faas: requestId === undefined ? {} : { invocationId: requestId },
        }),
      );
    } catch (e) {
      reply = this.finish(errorReply(BaseError.cast(e)), headers['origin']);
    }
    const remainingMs = context?.getRemainingTimeInMillis?.();
    await deferred.settle(
      remainingMs === undefined
        ? this.settleMs
        : Math.min(this.settleMs, remainingMs - ANSWER_RESERVE_MS),
    );
    return this._result(event, reply);
  }

  private _result(event: AwsLambdaEvent, reply: HttpReply): AwsLambdaResult {
    const payload = replyPayload(reply);
    const all: Record<string, string | readonly string[]> =
      payload === undefined
        ? { ...reply.headers }
        : { ...reply.headers, 'Content-Type': payload.contentType };
    const headers: Record<string, string> = {};
    const lists: Record<string, readonly string[]> = {};
    for (const [name, value] of Object.entries(all)) {
      if (typeof value === 'string') {
        headers[name] = value;
      } else {
        lists[name] = value;
      }
    }
    // Bytes go out as base64, which API Gateway turns back into the file.
    const isBase64Encoded = payload !== undefined && typeof payload.content !== 'string';
    const body =
      payload === undefined
        ? ''
        : typeof payload.content === 'string'
          ? payload.content
          : Buffer.from(payload.content).toString('base64');
    if (isHttpEvent(event)) {
      // Payload 2.0 carries cookies apart; other lists are joined.
      const { 'Set-Cookie': cookies, ...rest } = lists;
      for (const [name, values] of Object.entries(rest)) {
        headers[name] = values.join(', ');
      }
      return cookies === undefined
        ? { statusCode: reply.status, headers, body, isBase64Encoded }
        : { statusCode: reply.status, headers, cookies, body, isBase64Encoded };
    }
    const multi: Record<string, readonly string[]> = {
      ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, [v]])),
      ...lists,
    };
    if (event.requestContext?.elb === undefined) {
      return Object.keys(lists).length === 0
        ? { statusCode: reply.status, headers, body, isBase64Encoded }
        : { statusCode: reply.status, multiValueHeaders: multi, body, isBase64Encoded };
    }
    // ALB answers with a status text, and with multi-value headers when they are on; without
    // them a header goes out once, so only the last value of a list is sent.
    const statusDescription = `${String(reply.status)} ${STATUS_TEXT[reply.status] ?? ''}`.trim();
    if (event.multiValueHeaders !== undefined && event.multiValueHeaders !== null) {
      return {
        statusCode: reply.status,
        statusDescription,
        multiValueHeaders: multi,
        body,
        isBase64Encoded,
      };
    }
    for (const [name, values] of Object.entries(lists)) {
      const last = values.at(-1);
      if (last !== undefined) {
        headers[name] = last;
      }
    }
    return { statusCode: reply.status, statusDescription, headers, body, isBase64Encoded };
  }
}
