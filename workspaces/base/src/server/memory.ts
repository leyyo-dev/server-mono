import type { ProviderFactory } from '@leyyo/core';
import type { HttpFile, HttpMethod } from '@leyyo/common-http';
import { HttpFunctionProvider } from './function.ts';
import { HttpServerSetup, type HttpReply, type HttpServerSetupOptions } from './provider.ts';
import { parseQuery } from './router.ts';

/** A request given to `MemoryHttpProvider.inject`; the parts left out are empty. */
export interface InjectedRequest {
  readonly method: HttpMethod;
  /** The path with an optional query string: `/orders?limit=5`. */
  readonly path: string;
  readonly query?: Readonly<Record<string, string | readonly string[]>>;
  /**
   * Header names in any case. Without a `content-type`, a `body` that is neither a string nor bytes
   * is sent as `application/json`, as a client sends it, so it is read as strictly as over the
   * network (`"100"` is no number); name another type to test another kind of body.
   */
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * The parsed body. Without `rawBody`, its bytes are made from it as a client would send them:
   * a string or bytes as they are, any other value as JSON.
   */
  readonly body?: unknown;
  /**
   * The body as the client sent it (`HttpRequest.rawBody`), for a check that signs the body
   * (`@VerifyWebhook` of `@leyyo/webhook-receiver`): a string is taken as UTF-8. Without `body`,
   * it is also the body: parsed as JSON when `content-type` names JSON, else the text.
   */
  readonly rawBody?: string | Uint8Array;
  readonly files?: Readonly<Record<string, readonly HttpFile[]>>;
  /**
   * The address the connection comes from, e.g. a proxy's: `HttpRequest.peer` and `ip` alike; none
   * by default.
   */
  readonly ip?: string;
}

/** The setup of `MemoryHttpProvider`. */
export class MemoryHttpSetup extends HttpServerSetup<MemoryHttpProvider> {}

/**
 * An HTTP server without a network, for tests: `inject` answers a request through the same
 * routes, input pipeline and answers as a real server; `listen` and `close` do nothing.
 */
export class MemoryHttpProvider extends HttpFunctionProvider {
  readonly native = undefined;

  /** The setup of an in-memory HTTP server: `.http(...)`, `.attach()`. */
  static create(name?: string): MemoryHttpSetup {
    const factory: ProviderFactory<MemoryHttpProvider, HttpServerSetupOptions> = (o, n) =>
      new MemoryHttpProvider(n, o);
    return new MemoryHttpSetup(name, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<HttpServerSetupOptions>) {
    super('memory', name, options.http);
  }

  /** Tests reach the internal routes through the one entry, whatever port the config sets. */
  protected override readonly shouldHideInternal: boolean = false;

  /** Tests stream from routes whose streams end; no warning. */
  protected override readonly shouldWarnOfBufferedStreams: boolean = false;

  /** Answers a request without a network. */
  inject(request: InjectedRequest): Promise<HttpReply> {
    const queryAt = request.path.indexOf('?');
    const path = queryAt < 0 ? request.path : request.path.slice(0, queryAt);
    // As `split('?', 2)` cut it: the search ends at a second `?`.
    const rest = queryAt < 0 ? '' : request.path.slice(queryAt + 1);
    const searchEnd = rest.indexOf('?');
    const query = parseQuery(searchEnd < 0 ? rest : rest.slice(0, searchEnd));
    // Header names in lowercase, as a server gives them; one loop, no arrays (server-532).
    const headers: Record<string, string> = {};
    if (request.headers !== undefined) {
      const given = request.headers;
      for (const key of Object.keys(given)) {
        // A value a caller left `undefined` stays so, as the copy by entries kept it.
        setOwn(headers, key.toLowerCase(), given[key]);
      }
    }
    if (headers['content-type'] === undefined && isJsonBody(request)) {
      headers['content-type'] = 'application/json';
    }
    return this.dispatch({
      method: request.method,
      path,
      query: request.query === undefined ? query : { ...query, ...request.query },
      headers,
      body: request.body === undefined ? this._bodyOf(request) : request.body,
      files: request.files ?? {},
      ...(request.ip === undefined ? {} : { ip: request.ip, peer: request.ip }),
      ...this._rawBodyOf(request),
    });
  }

  /**
   * The bytes of an injected body: `rawBody` as given, else made from `body`; none for a multipart
   * form (its parts are files) or without a body, like the real providers.
   */
  private _rawBodyOf(request: InjectedRequest): { rawBody?: Uint8Array } {
    const raw = request.rawBody ?? request.body;
    if (raw === undefined || request.files !== undefined) return {};
    if (raw instanceof Uint8Array) return { rawBody: raw };
    if (typeof raw === 'string') return { rawBody: new TextEncoder().encode(raw) };
    try {
      // A value JSON cannot write (a bigint, a cycle) has no bytes, like a body no client sends.
      return { rawBody: new TextEncoder().encode(JSON.stringify(raw)) };
    } catch {
      return {};
    }
  }

  /** The body read from `rawBody` when no `body` is given: JSON when `content-type` says so. */
  private _bodyOf(request: InjectedRequest): unknown {
    if (request.rawBody === undefined) return undefined;
    const text =
      typeof request.rawBody === 'string'
        ? request.rawBody
        : new TextDecoder().decode(request.rawBody);
    const type = Object.entries(request.headers ?? {}).find(
      ([key]) => key.toLowerCase() === 'content-type',
    )?.[1];
    if (type === undefined || !/[/+]json\b/i.test(type)) return text;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
}

/** Whether the injected body goes out as JSON: a value given parsed, not text, bytes or a form. */
function isJsonBody(request: InjectedRequest): boolean {
  const { body } = request;
  return (
    body !== undefined &&
    typeof body !== 'string' &&
    !(body instanceof Uint8Array) &&
    request.rawBody === undefined &&
    request.files === undefined
  );
}

/** Sets an own property, also for `__proto__`, as `Object.fromEntries` does. */
function setOwn(
  target: Record<string, string | undefined>,
  key: string,
  value: string | undefined,
): void {
  if (key === '__proto__') {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  } else {
    target[key] = value;
  }
}
