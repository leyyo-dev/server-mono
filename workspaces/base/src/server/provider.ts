import { DeveloperError, provider, Provider, ProviderSetup } from '@leyyo/core';
import type { HttpFile, HttpMethod } from '@leyyo/common-http';

/**
 * A request as the server sees it, whatever the framework: providers turn their framework's
 * request into it (body parsed, files taken out of multipart forms, header names lower case).
 */
export interface HttpRequest {
  readonly method: HttpMethod;
  /** The path without the query, e.g. `/orders/7`. */
  readonly path: string;
  /** Path parameters of the matched route: `/orders/:orderId` → `{ orderId: '7' }`. */
  readonly params: Readonly<Record<string, string>>;
  readonly query: Readonly<Record<string, string | readonly string[]>>;
  /** Header names in lower case. */
  readonly headers: Readonly<Record<string, string>>;
  /** The parsed JSON body, or the fields of a multipart form; `undefined` without a body. */
  readonly body: unknown;
  /** Files of a multipart form, by field. */
  readonly files: Readonly<Record<string, readonly HttpFile[]>>;
  /** The client's address, when the framework knows it. */
  readonly ip?: string;
}

/** What the server answers; providers write it with their framework. */
export interface HttpReply {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  /** JSON-ready data, or the text of `contentType`; `undefined` sends no body. */
  readonly body: unknown;
  /**
   * Set when the handler answers text instead of JSON (`setContentType`): `body` is then a string
   * sent as it is, with this media type.
   */
  readonly contentType?: string;
}

/** What a provider writes for a reply: the media type and the bytes as text. */
export interface HttpReplyPayload {
  readonly contentType: string;
  readonly text: string;
}

/**
 * The body of a reply as providers write it: the handler's text with its own media type, or the
 * JSON of the body; `undefined` when the reply has no body.
 */
export function replyPayload(reply: HttpReply): HttpReplyPayload | undefined {
  if (reply.body === undefined) {
    return undefined;
  }
  if (reply.contentType !== undefined && typeof reply.body === 'string') {
    return { contentType: reply.contentType, text: reply.body };
  }
  return { contentType: 'application/json; charset=utf-8', text: JSON.stringify(reply.body) };
}

/** A route as a provider registers it: the full path and how to answer. */
export interface HttpProviderRoute {
  readonly method: HttpMethod;
  /** The full path with `:param` segments, context path included: `/orders-api/orders/:orderId`. */
  readonly path: string;
  handle(request: HttpRequest): Promise<HttpReply>;
}

/** Where the server listens once it started. */
export interface HttpAddress {
  readonly host: string;
  readonly port: number;
}

/** Leyyo options of every HTTP server (`.http(...)`). */
export interface HttpServerOptions {
  /** 8040 by default; 0 picks a free port. */
  readonly port?: number;
  /** `0.0.0.0` by default. */
  readonly host?: string;
  /**
   * Prefix of every route: the service's name (`orders-api` → `/orders-api/...`), or `false`
   * for none (a gateway). None by default.
   */
  readonly contextPath?: string | false;
  /** The largest JSON body; 1 MB by default. Larger ones are answered with 413. */
  readonly bodyLimitBytes?: number;
  /** The largest multipart request (all its files); 10 MB by default. */
  readonly uploadLimitBytes?: number;
}

/** Options an HTTP server setup collects, by setup method. */
export interface HttpServerSetupOptions {
  readonly http?: HttpServerOptions;
}

/** The setup of an HTTP server: `.http(...)`, the framework's own method, `.attach()`. */
export class HttpServerSetup<
  P extends HttpServerProvider,
  O extends HttpServerSetupOptions = HttpServerSetupOptions,
> extends ProviderSetup<P, O> {
  /** The options every HTTP server takes. */
  http(options: HttpServerOptions): this {
    return this.set('http', options);
  }
}

const CONTEXT_PATH = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * The HTTP framework the application runs on (Express, Fastify...), one per process. The
 * routes, the input, the errors and the answers are Leyyo's; the provider only takes requests
 * into `HttpRequest`s and writes `HttpReply`s.
 */
export abstract class HttpServerProvider<N = unknown> extends Provider<N> {
  readonly area = 'http-server';
  readonly port: number;
  readonly host: string;
  /** `''` or `/name`. */
  readonly contextPath: string;
  readonly bodyLimitBytes: number;
  readonly uploadLimitBytes: number;

  /**
   * Takes the technology, the name and the options every HTTP server shares.
   * @throws {DeveloperError} `leyyo.http.invalid-context-path`.
   */
  protected constructor(tech: string, name: string | undefined, options: HttpServerOptions = {}) {
    super(tech, name);
    const contextPath = options.contextPath ?? false;
    if (contextPath !== false && !CONTEXT_PATH.test(contextPath)) {
      throw new DeveloperError(
        'leyyo.http.invalid-context-path',
        `The context path is a kebab-case name such as 'orders-api', not '${contextPath}'`,
        { contextPath },
      );
    }
    this.port = options.port ?? 8040;
    this.host = options.host ?? '0.0.0.0';
    this.contextPath = contextPath === false ? '' : `/${contextPath}`;
    this.bodyLimitBytes = options.bodyLimitBytes ?? 1_048_576;
    this.uploadLimitBytes = options.uploadLimitBytes ?? 10_485_760;
  }

  /** Registers a route; called for every route before `listen`. */
  abstract addRoute(route: HttpProviderRoute): void;

  /** Starts listening; the routes are registered by then. */
  abstract listen(): Promise<HttpAddress>;

  /** Stops taking requests and waits for the running ones. */
  abstract close(): Promise<void>;
}

provider.defineArea<HttpServerProvider>({ area: 'http-server', base: HttpServerProvider });
