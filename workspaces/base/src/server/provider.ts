import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  type AnyClass,
  DeveloperError,
  provider,
  Provider,
  ProviderSetup,
  setupError,
} from '@leyyo/core';
import { mediaVersion, type HttpFile, type HttpMethod } from '@leyyo/common-http';
import { reservedPath } from './reserved-path.ts';
import { CorsPolicy, type CorsOptions, type RequestHeaders } from './cors.ts';
import type { CompressionOptions, ReplyFinishSettings } from './reply-finish.ts';
import { SecurityHeaders, type SecurityHeadersOptions } from './security-headers.ts';
import { httpStatic } from './static.ts';
import type { HttpReplyStream } from './stream.ts';
import { varyHeader } from './vary.ts';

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
  /** The invocation of a function platform; only its providers set it (`faasCall`). */
  readonly faas?: FaasRequest;
}

/** What a function platform tells about one invocation. */
export interface FaasRequest {
  /** The platform's id of the invocation. */
  readonly invocationId?: string;
  /** Whether it is the first invocation of the process; `dispatch` sets it. */
  readonly isColdStart?: boolean;
}

/** What the server answers; providers write it with their framework. */
export interface HttpReply {
  readonly status: number;
  /**
   * The status text instead of the standard one (`404 leyyo.http.RouteNotFoundError` of an error
   * answer); only HTTP/1.1 has one, and only the providers of a Node.js server write it.
   */
  readonly statusText?: string;
  /** A list only for headers that are sent once per value: `Set-Cookie`. */
  readonly headers: Readonly<Record<string, string | readonly string[]>>;
  /** JSON-ready data, or the text of `contentType`; `undefined` sends no body. */
  readonly body: unknown;
  /**
   * Set when the handler answers text instead of JSON (`setContentType`): `body` is then a string
   * sent as it is, with this media type.
   */
  readonly contentType?: string;
  /**
   * The version of the route that answered (`@Version`); a JSON answer names it in its
   * `Content-Type` from version 2 (`application/json; charset=utf-8; version=2`).
   */
  readonly version?: number;
  /**
   * Set when the handler returned an async iterable: its items as SSE or NDJSON, written as they
   * come (`pipeStream`) or read to the end where the platform cannot (`bufferReply`); `body` is
   * `undefined` then.
   */
  readonly stream?: HttpReplyStream;
}

/** What a provider writes for a reply: the media type and the content, text or bytes. */
export interface HttpReplyPayload {
  readonly contentType: string;
  /** Text, or bytes (a file to download) that the provider writes as they are. */
  readonly content: string | Uint8Array;
}

/**
 * The body of a reply as providers write it: bytes as they are (`application/octet-stream` unless
 * the handler set a media type), the handler's text with its own media type, or the JSON of the
 * body, with the version of the route from 2; `undefined` when the reply has no body.
 */
export function replyPayload(reply: HttpReply): HttpReplyPayload | undefined {
  if (reply.body === undefined) {
    return undefined;
  }
  if (reply.body instanceof Uint8Array) {
    return { contentType: reply.contentType ?? 'application/octet-stream', content: reply.body };
  }
  if (reply.contentType !== undefined && typeof reply.body === 'string') {
    return { contentType: reply.contentType, content: reply.body };
  }
  return {
    contentType: mediaVersion.of('application/json; charset=utf-8', reply.version ?? 1),
    content: JSON.stringify(reply.body),
  };
}

/**
 * The headers of a reply as frameworks take them: a mutable copy, lists (`Set-Cookie`) as
 * arrays, so each value goes out as a header of its own.
 */
export function replyHeaders(reply: HttpReply): Record<string, string | string[]> {
  return Object.fromEntries(
    Object.entries(reply.headers).map(([name, value]) => [
      name,
      typeof value === 'string' ? value : [...value],
    ]),
  );
}

/** A route as a provider registers it: the full path and how to answer. */
export interface HttpProviderRoute {
  readonly method: HttpMethod;
  /** The full path with `:param` segments, context path included: `/orders-api/orders/:orderId`. */
  readonly path: string;
  /**
   * The class that serves it; only a class whose FQN starts with `leyyo.` may serve a path under
   * `/leyyo/` (Leyyo's own endpoints). Without one the route is the application's.
   */
  readonly owner?: AnyClass;
  handle(request: HttpRequest): Promise<HttpReply>;
}

/**
 * A protocol upgrade on one path (a WebSocket server), handed on from Node's `upgrade` event of
 * the HTTP server, so the protocol shares the server's port.
 */
export interface HttpUpgrade {
  /** The full path, context path included: `/orders-api/ws`. */
  readonly path: string;
  /** The class that serves it, as `HttpProviderRoute.owner`. */
  readonly owner?: AnyClass;
  /** Takes over the socket; `head` is the first packet of the upgraded stream. */
  handle(request: IncomingMessage, socket: Duplex, head: Buffer): void;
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
  /** Cross-origin requests from browsers; off by default (a gateway in front answers them). */
  readonly cors?: CorsOptions;
  /** Security headers on every answer, by helmet; off by default. */
  readonly securityHeaders?: SecurityHeadersOptions;
  /**
   * How the query is read: `flat` (default) keeps every key as it is (`a[b]` is one key), `nested`
   * turns brackets and dots into objects and lists by `qs` (`a[b]=1&c[]=2` → `{ a: { b: '1' }, c:
   * ['2'] }`) before the input is built. Filters go in the body of `POST .../filter` anyway.
   */
  readonly query?: HttpQueryMode;
  /**
   * Compresses answers by `Accept-Encoding` (Brotli, zstd, gzip) above a size, for text and JSON;
   * `true` for the defaults. Off by default (a gateway in front usually compresses).
   */
  readonly compression?: boolean | CompressionOptions;
  /** A weak `ETag` on successful GET answers; `If-None-Match` with it answers 304. Off by default. */
  readonly etag?: boolean;
  /** `Server-Timing: app;dur=...` with the time the server spent on the call. Off by default. */
  readonly serverTiming?: boolean;
}

/** How the query of a request is read: as flat keys, or nested by `qs`. */
export type HttpQueryMode = 'flat' | 'nested';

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
  /** How the query is read (`HttpServerOptions.query`). */
  readonly queryMode: HttpQueryMode;
  /** What the server does to an answer after the handler: compression, ETag, Server-Timing. */
  readonly finishSettings: ReplyFinishSettings;
  /**
   * Whether the server hands protocol upgrades on (`addUpgrade`): the servers on `node:http` do,
   * function platforms do not.
   */
  readonly supportsUpgrade: boolean = false;
  private readonly _upgrades = new Map<string, HttpUpgrade>();
  private readonly _cors: CorsPolicy | undefined;
  private readonly _security: SecurityHeaders | undefined;

  /**
   * Takes the technology, the name and the options every HTTP server shares.
   * @throws {DeveloperError} `leyyo.http.invalid-context-path`,
   * `leyyo.http.cors-credentials-any-origin`, `leyyo.http.security-headers`.
   */
  protected constructor(tech: string, name: string | undefined, options: HttpServerOptions = {}) {
    super(tech, name);
    const contextPath = options.contextPath ?? false;
    if (contextPath !== false && !CONTEXT_PATH.test(contextPath)) {
      throw new DeveloperError(
        'leyyo.http.invalid-context-path',
        `The context path is a kebab-case name such as 'orders-api', not '${contextPath}'`,
        {
          contextPath,
          hint: 'The context path is the first segment of every route of the service (/orders-api/...), one kebab-case name without slashes.',
          fix: "FastifyProvider.create().http({ contextPath: 'orders-api' }), or leave contextPath out to serve at the root.",
        },
      );
    }
    this.port = options.port ?? 8040;
    this.host = options.host ?? '0.0.0.0';
    this.contextPath = contextPath === false ? '' : `/${contextPath}`;
    this.bodyLimitBytes = options.bodyLimitBytes ?? 1_048_576;
    this.uploadLimitBytes = options.uploadLimitBytes ?? 10_485_760;
    this.queryMode = options.query ?? 'flat';
    this.finishSettings = {
      compression:
        options.compression === undefined || options.compression === false
          ? undefined
          : options.compression === true
            ? {}
            : options.compression,
      isEtag: options.etag === true,
      isServerTiming: options.serverTiming === true,
    };
    this._cors = options.cors === undefined ? undefined : new CorsPolicy(options.cors);
    this._security =
      options.securityHeaders === undefined
        ? undefined
        : new SecurityHeaders(options.securityHeaders);
  }

  /**
   * The answer to a CORS preflight, before any route is looked up; `undefined` when CORS is off
   * or the request is not a preflight. Every provider asks it first.
   */
  protected preflight(method: string, headers: RequestHeaders): HttpReply | undefined {
    const cors = this._cors?.preflight(method, headers);
    return cors === undefined
      ? undefined
      : this.finish({ status: 204, headers: cors, body: undefined });
  }

  /**
   * Adds the security and CORS headers to an answer, for the request's `Origin`; every provider
   * writes its answers through it, error answers too. The handler's own headers win; `Vary`
   * keeps the names of both.
   */
  protected finish(reply: HttpReply, origin?: string): HttpReply {
    if (this._cors === undefined && this._security === undefined) {
      return reply;
    }
    const cors = this._cors?.answer(origin);
    const vary = varyHeader.merge(cors?.['Vary'], reply.headers['Vary']);
    return {
      ...reply,
      headers: {
        ...this._security?.headers,
        ...cors,
        ...reply.headers,
        ...(vary === undefined ? {} : { Vary: vary }),
      },
    };
  }

  /**
   * The answer of a static file (`httpStatic.serve`) for a request no route takes, with the
   * security and CORS headers; `undefined` when the request names none. Every provider asks it
   * before it answers 404, so static files are served the same everywhere.
   * @param method - The method of the request; only `GET` and `HEAD` find a file.
   * @param path - The full path without the query, as it came.
   * @param headers - The headers, names in lower case.
   */
  protected async staticReply(
    method: string,
    path: string,
    headers: Readonly<Record<string, string>>,
  ): Promise<HttpReply | undefined> {
    const reply = await httpStatic.answer({ method, path, headers }, this.contextPath);
    return reply === undefined ? undefined : this.finish(reply, headers['origin']);
  }

  /**
   * Hands the upgrades of a path to `upgrade.handle` (a WebSocket server); called before `listen`.
   * The path below the context path must not be under `/leyyo/` unless its owner is Leyyo's.
   * @throws {DeveloperError} `leyyo.http.reserved-path` for a path under `/leyyo/`,
   * `leyyo.http.upgrade-unsupported` when the server cannot,
   * `leyyo.http.duplicate-upgrade` for a path taken already.
   */
  addUpgrade(upgrade: HttpUpgrade): void {
    reservedPath.check(
      reservedPath.belowOf(this.contextPath, upgrade.path),
      { path: upgrade.path },
      `${this.label}.addUpgrade`,
      upgrade.owner,
    );
    if (!this.supportsUpgrade) {
      throw setupError(
        'leyyo.http.upgrade-unsupported',
        `The HTTP server ${this.label} cannot take protocol upgrades (WebSocket); run on a server of node:http (node, express, fastify)`,
        {
          provider: this.label,
          path: upgrade.path,
          hint: 'A protocol upgrade (WebSocket) takes the socket of node:http; a server without one (the cloud function providers) cannot hand it over.',
          fix: 'Run the service on NodeHttpProvider, ExpressProvider or FastifyProvider, e.g. FastifyProvider.create().attach(), or leave the WebSocket server out of this deployment.',
        },
      );
    }
    if (this._upgrades.has(upgrade.path)) {
      throw setupError(
        'leyyo.http.duplicate-upgrade',
        `The upgrades of ${upgrade.path} are taken already`,
        {
          path: upgrade.path,
          hint: 'The upgrades of a path go to one handler; a second one for the same path would never be reached.',
          fix: "Give each WebSocket server its own path (e.g. '/ws/orders' and '/ws/chat'), or add the path once.",
        },
      );
    }
    this._upgrades.set(upgrade.path, upgrade);
  }

  /**
   * Passes an upgrade to the handler of its path; another path is answered with 404 and closed.
   * Providers on `node:http` call it from the server's `upgrade` event.
   */
  protected upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    const found = this._upgrades.get(path);
    if (found === undefined) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    found.handle(request, socket, head);
  }

  /**
   * Registers a route; called for every route before `listen`. The path below the context path
   * must not be under `/leyyo/` unless its owner is Leyyo's (`HttpProviderRoute.owner`).
   * @throws {DeveloperError} `leyyo.http.reserved-path`.
   */
  addRoute(route: HttpProviderRoute): void {
    reservedPath.check(
      reservedPath.belowOf(this.contextPath, route.path),
      route,
      `${this.label}.addRoute`,
      route.owner,
    );
    this.mountRoute(route);
  }

  /** Registers a route with the framework, after `addRoute` checked it. */
  protected abstract mountRoute(route: HttpProviderRoute): void;

  /** Starts listening; the routes are registered by then. */
  abstract listen(): Promise<HttpAddress>;

  /** Stops taking requests and waits for the running ones. */
  abstract close(): Promise<void>;
}

provider.defineArea<HttpServerProvider>({ area: 'http-server', base: HttpServerProvider });
