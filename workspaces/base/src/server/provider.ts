import {
  METHODS,
  STATUS_CODES,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { Duplex } from 'node:stream';
import {
  type AnyClass,
  asl,
  BaseError,
  config,
  correlation,
  MethodNotAllowedError,
  DeveloperError,
  logger,
  provider,
  Provider,
  ProviderSetup,
  setupError,
} from '@leyyo/core';
import { mediaVersion, type HttpFile, type HttpMethod } from '@leyyo/common-http';
import { MAX_TIMER_MS, ServerConfig } from '../config/server.config.ts';
import { accessLog } from './access-log.ts';
import type { BodyLimits } from './body.ts';
import { errorReply } from './errors.ts';
import { InvalidPathError } from './errors/invalid-path.error.ts';
import { reservedPath } from './reserved-path.ts';
import { CorsPolicy, type CorsOptions, type RequestHeaders } from './cors.ts';
import type { CompressionOptions, ReplyFinishSettings } from './reply-finish.ts';
import { SecurityHeaders, type SecurityHeadersOptions } from './security-headers.ts';
import { ClientGoneError } from './errors/client-gone.error.ts';
import { RouteNotFoundError } from './errors/route-not-found.error.ts';
import { HttpRouter } from './router.ts';
import { uploadFiles, type UploadStorageMode } from './upload-files.ts';
import { httpServerMetrics } from './metrics.ts';
import { httpStatic } from './static.ts';
import type { HttpReplyStream } from './stream.ts';
import { varyHeader } from './vary.ts';

const log = logger.named('leyyo.http.HttpServerProvider');

/** The order of the methods of an `Allow` header. */
const ALLOW_ORDER: readonly string[] = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

/** The methods `node:http` knows: the metrics label of an unmatched request is one of them. */
const KNOWN_METHODS: ReadonlySet<string> = new Set(METHODS);

/** The metrics label of a method the server does not know (OpenTelemetry `http.request.method`). */
const OTHER_METHOD = '_OTHER';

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
  /**
   * The bytes of the body as they came, for a body that is not a multipart form: what a signature
   * of the body covers (a webhook, `@VerifyWebhook` of `@leyyo/webhook-receiver`). Never parse it
   * again for the input; `body` is that.
   */
  readonly rawBody?: Uint8Array;
  /**
   * The client's address as the framework reports it; it follows the framework's trust-proxy
   * setting (the left-most `X-Forwarded-For`, chosen by the client, when that is on). For logs
   * only (`CallRequest.ip` of `@leyyo/core`).
   */
  readonly ip?: string;
  /**
   * The address no header can change (`CallRequest.peer` of `@leyyo/core`): the socket's
   * `remoteAddress` on a server, never a framework's trust-proxy result; on a function platform
   * the address its front end saw, as each provider documents. What every trust decision reads.
   */
  readonly peer?: string;
  /** The invocation of a function platform; only its providers set it (`faasCall`). */
  readonly faas?: FaasRequest;
  /**
   * Aborted when the client closes its connection before the answer is written, with a
   * `ClientGoneError` (server-27); the handler's `ctx.signal` follows it, so work nobody waits
   * for can stop (`fetch(url, { signal: ctx.signal })`, a query, `GRAPHQL_SIGNAL` of
   * leyyo/graphql-mono). Set by the providers on a Node.js server; a function platform has none.
   */
  readonly signal?: AbortSignal;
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
  /**
   * Whether the route takes the files of a multipart form (an `@Upload` field). `false` reads a
   * multipart body within `bodyLimitBytes` instead of `uploadLimitBytes`, so a route without
   * uploads never buffers a large form before its checks run. Unset (a route a package adds,
   * such as a GraphQL endpoint with uploads) takes files.
   */
  readonly acceptsUploads?: boolean;
  /**
   * Whether the route answers server-sent events (`@EventStream`): a platform that cannot send an
   * answer in parts warns of it at mount. Unset: no.
   */
  readonly isEventStream?: boolean;
  /**
   * Whether the fixed parts of the path match in any case (`/Orders/All` finds `/orders/all`), to
   * imitate a legacy API (server-26); path parameters keep the case they came in. Unset: the
   * path matches case-sensitively, as on every provider.
   */
  readonly isCaseInsensitive?: boolean;
  /**
   * Where the files of its multipart forms are kept while the call runs (server-375). Unset: in
   * memory; a route a package adds keeps them there unless it says otherwise and removes its temp
   * files itself (`uploadFiles.release`).
   */
  readonly uploadStorage?: UploadStorageMode;
  handle(request: HttpRequest): Promise<HttpReply>;
}

/**
 * A protocol upgrade on one path (a WebSocket server) on Node.js, handed on from Node's `upgrade`
 * event of the HTTP server, so the protocol shares the server's port
 * (`NodeHttpServerProvider`).
 * @see RFC 6455
 */
export interface NodeHttpUpgrade {
  /** The full path, context path included: `/orders-api/ws`. */
  readonly path: string;
  /** The class that serves it, as `HttpProviderRoute.owner`. */
  readonly owner?: AnyClass;
  /** Takes over the socket; `head` is the first packet of the upgraded stream. */
  handle(request: IncomingMessage, socket: Duplex, head: Buffer): void;
}

/**
 * A protocol upgrade a server takes (`addUpgrade`): on Node.js the socket of `node:http`
 * (`NodeHttpUpgrade`); a fetch runtime's variant (a `WebSocketPair` of an edge runtime) joins
 * this union when such a provider exists (`docs/edge.md` E8 of leyyo/common-mono).
 */
export type HttpUpgrade = NodeHttpUpgrade;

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
  /**
   * The largest multipart request (all its files and fields); 10 MB by default. Its fields
   * together stay within `bodyLimitBytes`.
   */
  readonly uploadLimitBytes?: number;
  /**
   * Where the files of multipart forms are kept while a call runs: `'memory'` (default), `'temp'`
   * (a temp file each, in `SERVER_UPLOAD_TEMP_DIR`, else `os.tmpdir()`), or `{ spillBytes }`
   * (memory up to that size, then a temp file). `@UploadStorage(...)` changes it for a controller
   * or a route. Temp files are removed when the call ends unless the handler moved them
   * (`UploadedFile.moveTo`); a server without a disk (`canWriteTempFiles`) refuses it at mount.
   */
  readonly uploadStorage?: UploadStorageMode;
  /**
   * The folder of the temp files of uploads; `SERVER_UPLOAD_TEMP_DIR` otherwise, else
   * `os.tmpdir()` (`uploadFiles.dir`).
   */
  readonly uploadTempDir?: string;
  /**
   * Whether the routes of every controller match their fixed parts in any case, to imitate a
   * legacy API (`/api/Users` and `/api/users` alike); `@Controller({ isCaseInsensitive })` changes
   * it for one controller. Off by default: paths match case-sensitively (RFC 3986), the same on
   * every provider.
   */
  readonly isCaseInsensitive?: boolean;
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
  /**
   * Whether the context fields of an incoming W3C `baggage` header are taken into the call
   * (`propagation.fromInbound`); else `SERVER_IS_BAGGAGE_TRUSTED`. The transport's own setting
   * wins; without one `PROPAGATION_TRUSTED_KINDS` of `@leyyo/core` decides (none by default), so
   * a client outside cannot set them. Turn it on for an internal service whose callers are other
   * services (behind the gateway). The trace context (`traceparent`) is read either way.
   */
  readonly isBaggageTrusted?: boolean;
  /**
   * How long `close` waits for the running requests, 10 seconds by default. After it the streams
   * still open are stopped and every connection is closed, so an endless stream (server-sent
   * events) never keeps a shutdown waiting.
   */
  readonly drainTimeoutMs?: number;
  /**
   * The longest time a streamed answer waits for its client to take more bytes (its socket's
   * buffer full) before the stream is stopped and the socket destroyed; `SERVER_STREAM_WRITE_STALL_MS`
   * otherwise, 60 seconds by default; `0` turns it off.
   */
  readonly streamWriteStallMs?: number;
  /**
   * How long a request may take to arrive in full, headers and body; 300 seconds by default (a
   * slow client sending a large upload). Past it the connection is answered with 408 and closed.
   * `0` turns it off, which lets a client that sends a byte now and then hold a connection forever.
   */
  readonly requestTimeoutMs?: number;
  /** How long the headers of a request may take to arrive; 60 seconds by default. */
  readonly headersTimeoutMs?: number;
  /**
   * How long an idle keep-alive connection stays open; 72 seconds by default, longer than the
   * idle timeout of the load balancers in front (60 seconds), so they never reuse a connection the
   * server is closing.
   */
  readonly keepAliveTimeoutMs?: number;
}

/** Options of `HttpServerProvider.close`. */
export interface HttpCloseOptions {
  /**
   * The time the caller gives the whole close (the limit of the drain hook that runs it). The
   * wait for the running requests stays enough below it, a tenth of it and at most a second, that
   * the connections are cut and the close ends within it, also when `drainTimeoutMs` is longer.
   */
  readonly timeoutMs?: number;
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
  /** How long `close` waits for the running requests before it closes their connections. */
  readonly drainTimeoutMs: number;
  /**
   * How long a request may take, 300 seconds by default (`HttpServerOptions.requestTimeoutMs`):
   * the servers on `node:http` give it to Node (`NodeHttpServerProvider.timeouts`), the function
   * platforms bound a buffered stream with it.
   */
  readonly requestTimeoutMs: number;
  /** How the query is read (`HttpServerOptions.query`). */
  readonly queryMode: HttpQueryMode;
  /** Whether the controllers' routes match in any case by default (`HttpServerOptions`). */
  readonly isCaseInsensitive: boolean;
  /** Where the files of multipart forms are kept by default (`HttpServerOptions.uploadStorage`). */
  readonly uploadStorage: UploadStorageMode;
  /**
   * Whether the server can keep uploads in temp files (`uploadStorage` other than `'memory'`):
   * the servers on Node.js and the function platforms with a `/tmp` can; an edge runtime without
   * a disk cannot, and its routes refuse it at mount (`leyyo.http.upload-storage-unsupported`).
   */
  readonly canWriteTempFiles: boolean = true;
  private readonly _uploadTempDir: string | undefined;
  /** What the server does to an answer after the handler: compression, ETag, Server-Timing. */
  readonly finishSettings: ReplyFinishSettings;
  /**
   * Whether the server hands protocol upgrades on (`addUpgrade`): the servers on `node:http` do,
   * function platforms do not.
   */
  readonly canUpgrade: boolean = false;
  private readonly _upgrades = new Map<string, HttpUpgrade>();
  private readonly _isBaggageTrusted: boolean | undefined;
  private readonly _streamWriteStallMs: number | undefined;
  private readonly _cors: CorsPolicy | undefined;
  private readonly _security: SecurityHeaders | undefined;
  /** The streams being written, stopped when `close` runs out of time. */
  private readonly _streams = new Set<HttpReplyStream>();
  /** Every route added, for the methods a path has (`unmatchedReply`), whatever the framework. */
  private readonly _paths = new HttpRouter();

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
    this.drainTimeoutMs = options.drainTimeoutMs ?? 10_000;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 300_000;
    this.queryMode = options.query ?? 'flat';
    this.isCaseInsensitive = options.isCaseInsensitive === true;
    this.uploadStorage = options.uploadStorage ?? 'memory';
    this._uploadTempDir = options.uploadTempDir;
    this._isBaggageTrusted = options.isBaggageTrusted;
    const stallMs = options.streamWriteStallMs;
    if (
      stallMs !== undefined &&
      (!Number.isSafeInteger(stallMs) || stallMs < 0 || stallMs > MAX_TIMER_MS)
    ) {
      throw new DeveloperError(
        'leyyo.http.stream-write-stall',
        `streamWriteStallMs must be a whole number from 0 to ${String(MAX_TIMER_MS)}, not ${String(stallMs)}`,
        {
          streamWriteStallMs: stallMs,
          hint: 'streamWriteStallMs is how long a streamed answer waits for a client that reads nothing; 0 turns the limit off, and Node.js runs no longer timer.',
          fix: 'Give it in milliseconds in .http({ streamWriteStallMs: 60_000 }), or leave it out (SERVER_STREAM_WRITE_STALL_MS, 60 seconds).',
        },
      );
    }
    this._streamWriteStallMs = stallMs;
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
   * Whether the server takes the context fields of an incoming `baggage` header: the setup's
   * `isBaggageTrusted`, else `SERVER_IS_BAGGAGE_TRUSTED`, else `undefined`, which leaves it to
   * `PROPAGATION_TRUSTED_KINDS` of `@leyyo/core` (`propagation.isTrusted`).
   */
  get isBaggageTrusted(): boolean | undefined {
    return (
      this._isBaggageTrusted ??
      (config.isLoaded ? config.get(ServerConfig).isBaggageTrusted : undefined)
    );
  }

  /**
   * The folder of the temp files of uploads: the setup's `uploadTempDir`, else
   * `SERVER_UPLOAD_TEMP_DIR`, else `os.tmpdir()`.
   */
  get uploadTempDir(): string {
    return this._uploadTempDir ?? uploadFiles.dir;
  }

  /**
   * How long a streamed answer waits for its client to take more bytes before it is stopped and
   * its socket destroyed: the setup's `streamWriteStallMs`, else `SERVER_STREAM_WRITE_STALL_MS`,
   * else 60 seconds; `0` is off.
   */
  get streamWriteStallMs(): number {
    return (
      this._streamWriteStallMs ??
      (config.isLoaded ? config.get(ServerConfig).streamWriteStallMs : 60_000)
    );
  }

  /**
   * The headers of a Node.js request as `HttpRequest` takes them: names in lowercase as Node
   * gives them, several values of one header joined with `, `.
   */
  protected headersOf(headers: IncomingHttpHeaders): Record<string, string> {
    return Object.fromEntries(
      Object.entries(headers).flatMap(([name, value]) =>
        value === undefined ? [] : [[name, Array.isArray(value) ? value.join(', ') : value]],
      ),
    );
  }

  /**
   * The limits of the body of a request to `route`: a route that takes no files
   * (`acceptsUploads: false`) reads a multipart form within `bodyLimitBytes` too.
   */
  protected bodyLimitsOf(route?: HttpProviderRoute): BodyLimits {
    const storage = route?.uploadStorage ?? 'memory';
    return {
      bodyLimitBytes: this.bodyLimitBytes,
      uploadLimitBytes:
        route?.acceptsUploads === false ? this.bodyLimitBytes : this.uploadLimitBytes,
      // The files go to their storage as they are read (server-375).
      ...(storage === 'memory' ? {} : { uploads: { storage, dir: this.uploadTempDir } }),
    };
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
  protected finish(answer: HttpReply, origin?: string): HttpReply {
    const reply =
      answer.stream === undefined
        ? answer
        : {
            ...answer,
            stream: { ...this._tracked(answer.stream), writeStallMs: this.streamWriteStallMs },
          };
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
    if (!this.canUpgrade) {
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
   * The answer of a request whose serving failed, as `serveGuarded` writes it: the error reply
   * with the security and CORS headers, 400 for a path that cannot be read; a 5xx is logged once.
   * A provider whose framework hands it an error of its own (Express's error middleware) answers
   * it here.
   */
  protected answerFailure(
    request: IncomingMessage,
    response: ServerResponse,
    thrown: unknown,
  ): void {
    const error = this._errorOf(thrown);
    const reply = this.finish(errorReply(error), request.headers.origin);
    if (reply.status >= 500) {
      log.error('an http request failed', thrown, {
        provider: this.label,
        method: request.method,
      });
    }
    if (response.headersSent || response.writableEnded) {
      response.destroy();
      return;
    }
    try {
      for (const name of response.getHeaderNames()) {
        response.removeHeader(name);
      }
      const payload = replyPayload(reply);
      const headers = replyHeaders(reply);
      if (payload !== undefined) {
        headers['Content-Type'] = payload.contentType;
      }
      response
        .writeHead(reply.status, reply.statusText ?? STATUS_CODES[reply.status] ?? '', headers)
        .end(payload?.content);
    } catch {
      // Not even the error answer could be written; the client sees the connection close.
      response.destroy();
    }
  }

  /** The error to answer: Node's refusals of a malformed request are the client's (400). */
  private _errorOf(thrown: unknown): BaseError {
    const code = (thrown as { code?: unknown } | undefined)?.code;
    return thrown instanceof URIError || code === 'ERR_INVALID_URL'
      ? InvalidPathError.from(thrown)
      : BaseError.cast(thrown);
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
    this._paths.add(route);
  }

  /**
   * The answer to a request no route of its method takes, the same on every provider: a static
   * file (`httpStatic`); else, when the path has routes of other methods, `OPTIONS` answers 204
   * and any other method 405 (`MethodNotAllowedError`), both with `Allow` (server-42, server-25);
   * else 404 (`RouteNotFoundError`). With the security and CORS headers. A CORS preflight was
   * answered before (`preflight`); `HEAD` finds the `GET` route of a path before it gets here.
   * The 404, 405 and 204 are answered in a call context of their own (server-387), like a route's
   * call: the caller's correlation id when it is well-formed, else a new one, in the header and
   * the error body; the error filters and the log read that context; the metrics and the access
   * log count the answer without a route.
   * @see RFC 9110 15.5.6
   * @see RFC 9110 9.3.7
   * @param method - The method of the request.
   * @param path - The full path without the query, as it came.
   * @param headers - The headers, names in lower case.
   * @param ip - The client's address as the framework reports it (`HttpRequest.ip`), for the
   * access log.
   */
  protected async unmatchedReply(
    method: string,
    path: string,
    headers: Readonly<Record<string, string>>,
    ip?: string,
  ): Promise<HttpReply> {
    const started = performance.now();
    const file = await this.staticReply(method, path, headers);
    if (file !== undefined) {
      return file;
    }
    const given = correlation.fromHeaders(headers);
    const answer = () => this._unmatchedInCall(method, path, headers, ip, started);
    return given === undefined
      ? asl.run('http', answer)
      : asl.run('http', answer, { correlationId: given });
  }

  /** `unmatchedReply` without a static file, in the context of its call. */
  private _unmatchedInCall(
    method: string,
    path: string,
    headers: Readonly<Record<string, string>>,
    ip: string | undefined,
    started: number,
  ): HttpReply {
    const reply = this._unmatchedAnswer(method, path, headers);
    // The id of the call, as `correlation.toHeaders` writes it on a route's answer.
    const name = correlation.header;
    const id = asl.correlationId;
    const answered: HttpReply =
      name === undefined || id === undefined
        ? reply
        : { ...reply, headers: { ...reply.headers, [name]: id } };
    const durationMs = performance.now() - started;
    httpServerMetrics.measured(
      KNOWN_METHODS.has(method) ? method : OTHER_METHOD,
      '',
      answered.status,
      durationMs / 1000,
    );
    accessLog.write(
      ip === undefined ? { method, path } : { method, path, ip },
      undefined,
      answered,
      durationMs,
    );
    return answered;
  }

  /** The 404, 405 or 204 of `unmatchedReply`, with the security and CORS headers. */
  private _unmatchedAnswer(
    method: string,
    path: string,
    headers: Readonly<Record<string, string>>,
  ): HttpReply {
    const methods = this._paths.methodsOf(path);
    if (methods.length === 0) {
      return this.finish(errorReply(new RouteNotFoundError({ method, path })), headers['origin']);
    }
    const allow = ALLOW_ORDER.filter(
      (m) => methods.includes(m) || (m === 'HEAD' && methods.includes('GET')) || m === 'OPTIONS',
    ).join(', ');
    if (method === 'OPTIONS') {
      return this.finish(
        { status: 204, headers: { Allow: allow }, body: undefined },
        headers['origin'],
      );
    }
    const refused = errorReply(new MethodNotAllowedError({ method, path, allow }));
    return this.finish(
      { ...refused, headers: { ...refused.headers, Allow: allow } },
      headers['origin'],
    );
  }

  /** Registers a route with the framework, after `addRoute` checked it. */
  protected abstract mountRoute(route: HttpProviderRoute): void;

  /** The upgrade added for a path (`addUpgrade`), for a server that hands upgrades on. */
  protected upgradeOf(path: string): HttpUpgrade | undefined {
    return this._upgrades.get(path);
  }

  /** Stops the streams being written (`finish`): a close that ran out of time cuts them. */
  protected stopStreams(): void {
    for (const stream of this._streams) {
      stream.stop?.();
    }
    this._streams.clear();
  }

  /**
   * The path of a request with the fixed parts of its case-insensitive route written as the route
   * has them (`HttpRouter.casedPath`), so a framework that matches case-sensitively (Express,
   * Fastify) finds the route; the path as it is when no such route takes it.
   * @param method - The method of the request.
   * @param path - The path without the query, as it came.
   */
  protected casedPath(method: string, path: string): string {
    return this._paths.casedPath(method, path);
  }

  /**
   * The abort signal of a request (`HttpRequest.signal`): aborted with a `ClientGoneError` when
   * the connection closes before `res` finished, never after a written answer.
   */
  protected signalOf(res: ServerResponse): AbortSignal {
    const controller = new AbortController();
    res.once('close', () => {
      if (!res.writableFinished) {
        controller.abort(new ClientGoneError());
      }
    });
    return controller.signal;
  }

  /** Starts listening; the routes are registered by then. */
  abstract listen(): Promise<HttpAddress>;

  /**
   * Stops taking requests and waits for the running ones, at most `drainTimeoutMs` (less when
   * `options.timeoutMs` leaves less); then the open streams are stopped and every connection is
   * closed. A keep-alive connection closes as soon as its answer is sent.
   */
  abstract close(options?: HttpCloseOptions): Promise<void>;

  /** `drain` after the answers were told to close their connections. */
  /**
   * A stream that stays in `_streams` while it is written, for `drain`. It leaves them when it
   * ends, fails or is stopped, also when it is stopped before its first chunk (a client gone before
   * the answer was written): its `return()` then stops the handler's items (`stop`) and closes its
   * chunks (a file being read), which an async generator never started would not.
   */
  private _tracked(stream: HttpReplyStream): HttpReplyStream {
    const streams = this._streams;
    streams.add(stream);
    let inner: AsyncIterator<string | Uint8Array> | undefined;
    let isReleased = false;
    const release = (): void => {
      isReleased = true;
      streams.delete(stream);
    };
    const done: IteratorReturnResult<undefined> = { done: true, value: undefined };
    const stop = (): Promise<IteratorReturnResult<undefined>> => {
      if (isReleased) {
        return Promise.resolve(done);
      }
      release();
      stream.stop?.();
      const chunks = inner ?? stream.chunks[Symbol.asyncIterator]();
      // Never awaited: an iterator waiting for an item finishes its return() only after it.
      void Promise.resolve(chunks.return?.()).catch(() => undefined);
      return Promise.resolve(done);
    };
    const iterator: AsyncIterableIterator<string | Uint8Array> = {
      next: async () => {
        if (isReleased) {
          return done;
        }
        inner ??= stream.chunks[Symbol.asyncIterator]();
        try {
          const step = await inner.next();
          if (step.done === true) {
            release();
          }
          return step;
        } catch (e) {
          release();
          throw e;
        }
      },
      return: stop,
      [Symbol.asyncIterator]: () => iterator,
    };
    return {
      ...stream,
      chunks: iterator,
      stop: () => {
        void stop();
      },
    };
  }
}

provider.defineArea<HttpServerProvider>({ area: 'http-server', base: HttpServerProvider });
