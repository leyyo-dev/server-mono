import {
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
import {
  mediaVersion,
  type FaasRequest,
  type HttpMethod,
  type HttpRequest,
} from '@leyyo/common-http';
import { MAX_TIMER_MS, ServerConfig } from '../config/server.config.ts';
import { accessLog } from './access-log.ts';
import { httpServerAttachWatch } from './attach-watch.ts';
import type { BodyLimits, UploadField } from './body.ts';
import { errorReply } from './errors.ts';
import { InvalidPathError } from './errors/invalid-path.error.ts';
import { routeBodyLimit } from './route-body-limit.ts';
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
import { FQN } from '../leyyo/namespace.ts';

const log = logger.named(FQN.of('HttpServerProvider'));

/** The order of the methods of an `Allow` header. */
const ALLOW_ORDER: readonly string[] = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

/**
 * The methods of the metrics label of an unmatched request: those of HTTP itself and PATCH, as
 * OpenTelemetry's `http.request.method` names them. The other methods `node:http` knows (PURGE,
 * PROPFIND, REPORT, ...) are `_OTHER`, so made-up requests add no series (nvl-t766).
 * @see RFC 9110 9.3
 */
const KNOWN_METHODS: ReadonlySet<string> = new Set([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'DELETE',
  'CONNECT',
  'OPTIONS',
  'TRACE',
  'PATCH',
]);

/** The metrics label of a method the server does not know (OpenTelemetry `http.request.method`). */
const OTHER_METHOD = '_OTHER';

/**
 * The request as the server sees it (`HttpRequest`) and what a function platform tells about an
 * invocation (`FaasRequest`) live in leyyo/common-mono's `@leyyo/common-http`, next to
 * `HTTP_REQUEST`, and are re-exported here.
 */

/** The statuses that never carry a body. */
const BODILESS: ReadonlySet<number> = new Set([204, 304]);
export type { FaasRequest, HttpRequest };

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
  // One loop, no arrays per header: it runs on every answer (server-532).
  const out: Record<string, string | string[]> = {};
  const headers = reply.headers;
  for (const name of Object.keys(headers)) {
    const value = headers[name];
    if (value === undefined) {
      continue;
    }
    const copy = typeof value === 'string' ? value : [...value];
    if (name === '__proto__') {
      // An own property, as `Object.fromEntries` made it.
      Object.defineProperty(out, name, {
        value: copy,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } else {
      out[name] = copy;
    }
  }
  return out;
}

/** A route as a provider registers it: the full path and how to answer. */
export interface HttpProviderRoute {
  readonly method: HttpMethod;
  /** The full path with `:param` segments, context path included: `/orders-api/orders/:orderId`. */
  readonly path: string;
  /**
   * The class that serves it; only a class whose FQN starts with `leyyo.`, or one that extends the
   * contract of Leyyo the route is of, may serve a path under `/leyyo/` (Leyyo's own endpoints).
   * Without one the route is the application's.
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
   * The file fields of the route's forms (`@Upload`), by form field, each with its largest file
   * (server-490): the form reader refuses a file of another field before it keeps any of it and
   * stops a file past its size as it comes. Unset: a file of any field is taken within
   * `uploadLimitBytes` (a route a package adds, a lazy controller not loaded yet).
   */
  readonly uploadFields?: ReadonlyMap<string, UploadField> | undefined;
  /**
   * The most keys the root object of a JSON body may have before the route surely refuses it
   * (`BodyLimits.rootKeyLimit`, nvl-1018). Unset: every body is parsed.
   */
  readonly rootKeyLimit?: number | undefined;
  /**
   * Whether the route answers server-sent events (`@EventStream`): a platform that cannot send an
   * answer in parts warns of it at mount. Unset: no.
   */
  readonly isEventStream?: boolean;
  /**
   * Whether the route is internal (`ControllerOptions.isInternal`): a server on `node:http` with an
   * internal port serves it only there; any other server serves it like the rest. Unset: no.
   */
  readonly isInternal?: boolean;
  /**
   * Whether the route takes a body that is no form, no JSON and no text as a stream
   * (`@StreamBody`, `HttpRequest.bodyStream`): every version of the route asks for it. Unset:
   * the body is read whole, as on a lazy controller not loaded yet.
   */
  readonly isBodyStreamed?: boolean;
  /**
   * The largest body of the route, in bytes (`@BodyLimit` of `@leyyo/common-http`, server-395):
   * it replaces the server's `bodyLimitBytes` and `uploadLimitBytes` for the route, larger or
   * smaller, for every kind of body (JSON, text, bytes, a streamed body, the fields and files of a
   * form together). Read before the body is read; a larger body is answered with 413
   * (`BodyTooLargeError`), as past the server's limits. Unset: the server's limits.
   */
  readonly bodyLimitBytes?: number | undefined;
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

/**
 * The requests of one path prefix on Node.js, handed on as `node:http` made them, before any
 * routing: for a library that serves a protocol of its own over plain HTTP on the server's port
 * (the long polling of Socket.IO). The handler writes the whole answer itself; none of what the
 * server does for a route happens (no body is read, no CORS or security headers, no error body,
 * no metrics), only the limits of `node:http` hold (the header and request timeouts, the
 * connection limits) and a close of the server waits for the answer.
 */
export interface NodeHttpRawPath {
  /**
   * The full path prefix, context path included: `/orders-api/socket.io`. It takes the path
   * itself and everything below it (`/orders-api/socket.io/`, `.../socket.io/x`), never a path
   * that only starts with the same letters (`/orders-api/socket.iox`). A trailing slash is left
   * out.
   */
  readonly path: string;
  /** The class that serves it, as `HttpProviderRoute.owner`. */
  readonly owner?: AnyClass;
  /**
   * Answers a request. What it throws, or rejects with, is answered as every failure of the
   * server (500), when the answer has not started.
   */
  handle(request: IncomingMessage, response: ServerResponse): void | Promise<void>;
}

/**
 * The raw requests a server hands on (`addRawPath`): on Node.js those of `node:http`
 * (`NodeHttpRawPath`); a fetch runtime's variant joins this union when such a provider exists.
 */
export type HttpRawPath = NodeHttpRawPath;

/** Where the server listens once it started. */
export interface HttpAddress {
  readonly host: string;
  readonly port: number;
}

/** Leyyo options of every HTTP server (`.http(...)`). */
export interface HttpServerOptions {
  /** `SERVER_PORT`, else `PORT` (`ServerConfig`), else 8040; 0 picks a free port. */
  readonly port?: number;
  /**
   * The internal port (`SERVER_INTERNAL_PORT`): the servers on `node:http` serve the internal
   * routes (`@Controller({ isInternal: true })`, the probes and metrics of `@leyyo/app-infra`) on a
   * second listener there, and no longer on `port`; a platform with one entry point (a function, an
   * edge, fetch) does not serve them at all then (404). Unset, the default: one port serves all. 0
   * picks a free port.
   */
  readonly internalPort?: number;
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
   * Lets a client ask a route to only check its input (`Precognition: true`, as Laravel's
   * Precognition): the request checks (authentication, authorization), the input pipeline and the
   * input checks run, the handler never does, and the answer is 204 or the validation errors;
   * `Precognition-Validate-Only: title,address.city` keeps only the errors of those fields. Off by
   * default: the header is then ignored and the call is a real one.
   */
  readonly precognition?: boolean;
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
   * Whether the server trusts its network: the context fields of the incoming W3C `baggage`
   * header of every caller are taken into the call, token or not (`propagation.fromInbound`);
   * else `SERVER_IS_BAGGAGE_TRUSTED`; without one `PROPAGATION_TRUSTED_KINDS` of `@leyyo/core`
   * decides (none by default). Untrusted, a call's baggage is taken only when its token is a
   * machine token (`@RequireM2m` of `@leyyo/security`); a user's token or none is outside. Turn
   * it on only where every caller that can reach the server is a service (a mesh that admits only
   * them). The trace context (`traceparent`) is read either way.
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
   * The stall limit of server-sent events (`text/event-stream`); `SERVER_EVENT_STREAM_WRITE_STALL_MS`
   * otherwise, 5 seconds by default. The smaller of it and `streamWriteStallMs` wins; `0` leaves
   * event streams to `streamWriteStallMs`.
   */
  readonly eventStreamWriteStallMs?: number;
  /**
   * The most bytes of server-sent events held for a reader that falls behind before it is cut;
   * `SERVER_EVENT_STREAM_MAX_QUEUED_BYTES` otherwise, 1 MiB by default; `0` turns the queue off
   * (backpressure holds the producer).
   */
  readonly eventStreamMaxQueuedBytes?: number;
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
  /**
   * How often the server looks for requests past `headersTimeoutMs` or `requestTimeoutMs`. Node
   * looks every 30 seconds by default, so a limit of 2 seconds acted after 30; by default it is a
   * quarter of the smallest of the two limits, from 250 milliseconds to 30 seconds (server-538).
   */
  readonly timeoutCheckMs?: number;
  /**
   * The most connections the server holds at once; a connection past it is closed as it comes.
   * No limit by default (server-541).
   */
  readonly maxConnections?: number;
  /**
   * How long a connection may stay without a byte in either direction, at any point of a request
   * or between requests, before it is closed (`server.timeout` of Node, `connectionTimeout` of
   * Fastify). Off by default, as in Node: `headersTimeoutMs`, `requestTimeoutMs`,
   * `keepAliveTimeoutMs` and the stall limit of an answer already cut a slow client; set it for a
   * client that stops in the middle of a long answer or a long body (nvl-1059).
   */
  readonly socketTimeoutMs?: number;
  /**
   * The most connections from one address that may be still sending the headers of their first
   * request; one past it is closed as it comes (server-564). No limit by default: behind an
   * ingress, a gateway or a load balancer every connection comes from its address, so set it only
   * where clients connect directly, and stop slow headers at the edge otherwise.
   * `headersTimeoutMs` still frees each of them.
   */
  readonly maxPendingHeadersPerAddress?: number;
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
  /** The port of `.http({ port })`; unset, `SERVER_PORT` or `PORT` of `ServerConfig` is read. */
  private readonly _port: number | undefined;

  /**
   * The port the server listens on: `.http({ port })`, else `SERVER_PORT` or `PORT`
   * (`ServerConfig`), else 8040. Read when it starts, so a setup made before the config loads
   * takes the config's port too.
   */
  get port(): number {
    if (this._port !== undefined) {
      return this._port;
    }
    return config.isLoaded ? config.get(ServerConfig).port : 8040;
  }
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
  /** Whether a call may only check its input (`HttpServerOptions.precognition`). */
  readonly isPrecognitive: boolean;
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
  /** The body limits of the routes whose uploads stay in memory (`bodyLimitsOf`). */
  private readonly _bodyLimits = new WeakMap<HttpProviderRoute, BodyLimits>();
  /** What the server does to an answer after the handler: compression, ETag, Server-Timing. */
  readonly finishSettings: ReplyFinishSettings;
  /**
   * Whether the server hands protocol upgrades on (`addUpgrade`): the servers on `node:http` do,
   * function platforms do not.
   */
  readonly canUpgrade: boolean = false;
  private readonly _upgrades = new Map<string, HttpUpgrade>();
  /**
   * Whether the server hands on the raw requests of a path prefix (`addRawPath`): the servers on
   * `node:http` do, function platforms do not.
   */
  readonly canServeRaw: boolean = false;
  /** The raw paths by their prefix, without a trailing slash. */
  private readonly _rawPaths = new Map<string, HttpRawPath>();
  private readonly _isBaggageTrusted: boolean | undefined;
  private readonly _streamWriteStallMs: number | undefined;
  private readonly _eventStreamWriteStallMs: number | undefined;
  private readonly _eventStreamMaxQueuedBytes: number | undefined;
  private readonly _cors: CorsPolicy | undefined;
  private readonly _security: SecurityHeaders | undefined;
  /** The streams being written, stopped when `close` runs out of time. */
  private readonly _streams = new Set<HttpReplyStream>();
  /** The answers whose client is watched: a close of their connection aborts the call's signal. */
  private readonly _watchedClients = new Set<ServerResponse>();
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
    this._port = options.port;
    this.host = options.host ?? '0.0.0.0';
    this.contextPath = contextPath === false ? '' : `/${contextPath}`;
    this.bodyLimitBytes = options.bodyLimitBytes ?? 1_048_576;
    this.uploadLimitBytes = options.uploadLimitBytes ?? 10_485_760;
    this.drainTimeoutMs = options.drainTimeoutMs ?? 10_000;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 300_000;
    this.queryMode = options.query ?? 'flat';
    this.isPrecognitive = options.precognition === true;
    this.isCaseInsensitive = options.isCaseInsensitive === true;
    this.uploadStorage = options.uploadStorage ?? 'memory';
    this._uploadTempDir = options.uploadTempDir;
    this._isBaggageTrusted = options.isBaggageTrusted;
    for (const [field, stallMs, env, defaultMs] of [
      ['streamWriteStallMs', options.streamWriteStallMs, 'SERVER_STREAM_WRITE_STALL_MS', 60_000],
      [
        'eventStreamWriteStallMs',
        options.eventStreamWriteStallMs,
        'SERVER_EVENT_STREAM_WRITE_STALL_MS',
        5_000,
      ],
    ] as const) {
      if (
        stallMs !== undefined &&
        (!Number.isSafeInteger(stallMs) || stallMs < 0 || stallMs > MAX_TIMER_MS)
      ) {
        throw new DeveloperError(
          'leyyo.http.stream-write-stall',
          `${field} must be a whole number from 0 to ${String(MAX_TIMER_MS)}, not ${String(stallMs)}`,
          {
            [field]: stallMs,
            hint: `${field} is how long a streamed answer waits for a client that reads nothing; 0 turns the limit off, and Node.js runs no longer timer.`,
            fix: `Give it in milliseconds in .http({ ${field}: ${String(defaultMs)} }), or leave it out (${env}, ${String(defaultMs / 1000)} seconds).`,
          },
        );
      }
    }
    this._streamWriteStallMs = options.streamWriteStallMs;
    this._eventStreamWriteStallMs = options.eventStreamWriteStallMs;
    const maxQueued = options.eventStreamMaxQueuedBytes;
    if (maxQueued !== undefined && (!Number.isSafeInteger(maxQueued) || maxQueued < 0)) {
      throw new DeveloperError(
        'leyyo.http.event-stream-queue',
        `eventStreamMaxQueuedBytes must be a whole number of bytes from 0, not ${String(maxQueued)}`,
        {
          eventStreamMaxQueuedBytes: maxQueued,
          hint: 'eventStreamMaxQueuedBytes is how much of an event stream the server holds for a reader that falls behind; 0 turns the queue off.',
          fix: 'Give it in bytes in .http({ eventStreamMaxQueuedBytes: 1_048_576 }), or leave it out (SERVER_EVENT_STREAM_MAX_QUEUED_BYTES, 1 MiB).',
        },
      );
    }
    this._eventStreamMaxQueuedBytes = maxQueued;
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
   * Whether the server trusts its network, so it takes the `baggage` of every caller: the setup's
   * `isBaggageTrusted`, else `SERVER_IS_BAGGAGE_TRUSTED`, else `undefined`, which leaves it to
   * `PROPAGATION_TRUSTED_KINDS` of `@leyyo/core` (`propagation.isTrusted`). A machine token is
   * trusted either way (`propagation.trustCaller`).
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
   * The stall limit of server-sent events: the setup's `eventStreamWriteStallMs`, else
   * `SERVER_EVENT_STREAM_WRITE_STALL_MS`, else 5 seconds; `0` is off.
   */
  get eventStreamWriteStallMs(): number {
    return (
      this._eventStreamWriteStallMs ??
      (config.isLoaded ? config.get(ServerConfig).eventStreamWriteStallMs : 5_000)
    );
  }

  /**
   * The bytes of server-sent events held for a reader that falls behind: the setup's
   * `eventStreamMaxQueuedBytes`, else `SERVER_EVENT_STREAM_MAX_QUEUED_BYTES`, else 1 MiB; `0` is off.
   */
  get eventStreamMaxQueuedBytes(): number {
    return (
      this._eventStreamMaxQueuedBytes ??
      (config.isLoaded ? config.get(ServerConfig).eventStreamMaxQueuedBytes : 1_048_576)
    );
  }

  /**
   * The stall limit of a stream by its media type: an event stream takes the smaller of
   * `eventStreamWriteStallMs` and `streamWriteStallMs` (the one that is on), every other stream
   * `streamWriteStallMs` (server-535).
   */
  private _stallOf(contentType: string): {
    readonly writeStallMs: number;
    readonly writeStallOption: 'streamWriteStallMs' | 'eventStreamWriteStallMs';
  } {
    const streamMs = this.streamWriteStallMs;
    const byStream = { writeStallMs: streamMs, writeStallOption: 'streamWriteStallMs' } as const;
    if (!contentType.toLowerCase().startsWith('text/event-stream')) {
      return byStream;
    }
    const eventMs = this.eventStreamWriteStallMs;
    if (eventMs === 0 || (streamMs !== 0 && streamMs <= eventMs)) {
      return byStream;
    }
    return { writeStallMs: eventMs, writeStallOption: 'eventStreamWriteStallMs' };
  }

  /**
   * The read-ahead limit of a stream: server-sent events of a push source only (server-566,
   * server-572); a pull source keeps its backpressure.
   */
  private _queueOf(stream: HttpReplyStream): { readonly maxQueuedBytes?: number } {
    return stream.isPush === true &&
      stream.contentType.toLowerCase().startsWith('text/event-stream')
      ? { maxQueuedBytes: this.eventStreamMaxQueuedBytes }
      : {};
  }

  /**
   * The headers of a Node.js request as `HttpRequest` takes them: names in lowercase as Node
   * gives them, several values of one header joined with `, `.
   */
  protected headersOf(headers: IncomingHttpHeaders): Record<string, string> {
    // One loop, no arrays per header: it runs on every request (server-532).
    const out: Record<string, string> = {};
    for (const name in headers) {
      const value = headers[name];
      if (value === undefined || name === '__proto__') {
        continue;
      }
      out[name] = typeof value === 'string' ? value : value.join(', ');
    }
    return out;
  }

  /**
   * The limits of the body of a request to `route`: a route that takes no files
   * (`acceptsUploads: false`) reads a multipart form within `bodyLimitBytes` too, and the form
   * reader knows the route's file fields (`uploadFields`). A route with its own limit
   * (`HttpProviderRoute.bodyLimitBytes`) reads every body within it instead (server-395).
   */
  protected bodyLimitsOf(route?: HttpProviderRoute): BodyLimits {
    const storage = route?.uploadStorage ?? 'memory';
    // The limits of a route whose uploads stay in memory never change: made once (server-532).
    if (route !== undefined && storage === 'memory') {
      let limits = this._bodyLimits.get(route);
      if (limits === undefined) {
        limits = this._bodyLimitsOf(route, storage);
        this._bodyLimits.set(route, limits);
      }
      return limits;
    }
    return this._bodyLimitsOf(route, storage);
  }

  private _bodyLimitsOf(
    route: HttpProviderRoute | undefined,
    storage: UploadStorageMode,
  ): BodyLimits {
    const { bodyLimitBytes, uploadLimitBytes } = this;
    return {
      // Read per request: the route's own limit (`@BodyLimit`) is known once its lazy controller
      // is loaded (server-395).
      get bodyLimitBytes(): number {
        return route?.bodyLimitBytes ?? bodyLimitBytes;
      },
      get uploadLimitBytes(): number {
        return (
          route?.bodyLimitBytes ??
          (route?.acceptsUploads === false ? bodyLimitBytes : uploadLimitBytes)
        );
      },
      // The files go to their storage as they are read (server-375).
      ...(storage === 'memory' ? {} : { uploads: { storage, dir: this.uploadTempDir } }),
      // Read only by a multipart form: the route works them out from its versions.
      get uploadFields(): ReadonlyMap<string, UploadField> | undefined {
        return route?.uploadFields;
      },
      // Read per request too: the versions of a route stream their body or not (file-234).
      get isStreamed(): boolean {
        return route?.isBodyStreamed === true;
      },
      // Read only for a large JSON body: the versions tell once their lazy class is loaded.
      get rootKeyLimit(): number | undefined {
        return route?.rootKeyLimit;
      },
    };
  }

  /**
   * The answer to a CORS preflight, before any route is looked up; `undefined` when CORS is off
   * or the request is not a preflight. Every provider asks it first, so a preflight never reaches
   * an `OPTIONS` route (`@Options`): the preflight is the browser's question about the CORS rules,
   * which the server answers alike for every path; the route answers a plain `OPTIONS` (server-395).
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
  /** A reply without its body, its media type and its stream. */
  private _withoutBody(reply: HttpReply): HttpReply {
    if (reply.body === undefined && reply.stream === undefined && reply.contentType === undefined) {
      return reply;
    }
    const kept: HttpReply = {
      status: reply.status,
      headers: reply.headers,
      body: undefined,
      ...(reply.statusText === undefined ? {} : { statusText: reply.statusText }),
      ...(reply.version === undefined ? {} : { version: reply.version }),
    };
    return kept;
  }

  protected finish(given: HttpReply, origin?: string): HttpReply {
    // 204 and 304 never carry a body (RFC 9110 15.3.5, 15.4.5): a handler that answers its value
    // with one (a cache that answers 304 to a fresh ETag) sends none, on every provider (the Fetch
    // API refuses a body with them).
    const answer = BODILESS.has(given.status) ? this._withoutBody(given) : given;
    const reply =
      answer.stream === undefined
        ? answer
        : {
            ...answer,
            stream: {
              ...this._tracked(answer.stream),
              ...this._stallOf(answer.stream.contentType),
              ...this._queueOf(answer.stream),
            },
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
   * Hands the upgrades of a path to `upgrade.handle`. Returns a disposer for this registration.
   * The path below the context path must not be under `/leyyo/` unless its owner is Leyyo's.
   * @throws {DeveloperError} `leyyo.http.reserved-path` for a path under `/leyyo/`,
   * `leyyo.http.upgrade-unsupported` when the server cannot,
   * `leyyo.http.duplicate-upgrade` for a path taken already.
   */
  addUpgrade(upgrade: HttpUpgrade): () => void {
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
    const path = upgrade.path;
    this._upgrades.set(path, upgrade);
    let registered = true;
    return () => {
      if (registered) {
        registered = false;
        this._upgrades.delete(path);
      }
    };
  }

  /**
   * Hands the requests of a path prefix to `raw.handle` as they came, before any routing: the
   * prefix is taken from the routes, the static files and the 404 of the server. Returns a
   * disposer for this registration. The path below the context path must not be under `/leyyo/`
   * unless its owner is Leyyo's.
   * @throws {DeveloperError} `leyyo.http.invalid-raw-path` for a prefix that is not a path or is
   * the whole server, `leyyo.http.reserved-path` for a path under `/leyyo/`,
   * `leyyo.http.raw-path-unsupported` when the server cannot,
   * `leyyo.http.duplicate-raw-path` for a prefix taken already.
   */
  addRawPath(raw: HttpRawPath): () => void {
    const path = raw.path.replace(/\/+$/, '');
    if (!/^(\/[^/?#\s]+)+$/.test(path) || path === this.contextPath) {
      throw setupError(
        'leyyo.http.invalid-raw-path',
        `The raw path '${raw.path}' is not a path prefix below the root of the server`,
        {
          path: raw.path,
          hint: 'A raw path is a full path prefix such as /orders-api/socket.io: it starts with a slash, has no query, and is neither the root nor the context path itself, which would take every request from the routes.',
          fix: "Give the prefix of the library alone, e.g. provider.addRawPath({ path: '/orders-api/socket.io', handle }).",
        },
      );
    }
    reservedPath.check(
      reservedPath.belowOf(this.contextPath, path),
      { path },
      `${this.label}.addRawPath`,
      raw.owner,
    );
    if (!this.canServeRaw) {
      throw setupError(
        'leyyo.http.raw-path-unsupported',
        `The HTTP server ${this.label} cannot hand on raw requests; run on a server of node:http (node, express, fastify, koa)`,
        {
          provider: this.label,
          path,
          hint: 'A raw path hands the request and the response of node:http to a library (the long polling of Socket.IO); a server without them (the cloud function providers, the fetch runtimes) has nothing to hand over.',
          fix: 'Run the service on NodeHttpProvider, ExpressProvider, FastifyProvider or KoaProvider, e.g. FastifyProvider.create().attach(), or leave the library out of this deployment.',
        },
      );
    }
    if (this._rawPaths.has(path)) {
      throw setupError(
        'leyyo.http.duplicate-raw-path',
        `The raw requests of ${path} are taken already`,
        {
          path,
          hint: 'The requests of a prefix go to one handler; a second one for the same prefix would never be reached.',
          fix: "Give each library its own prefix (e.g. '/socket.io' and '/sockjs'), or add the prefix once.",
        },
      );
    }
    this._rawPaths.set(path, raw);
    let registered = true;
    return () => {
      if (registered) {
        registered = false;
        this._rawPaths.delete(path);
      }
    };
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
    // A target that is not a path is logged and counted as it came.
    const url = request.url ?? '/';
    const queryAt = url.indexOf('?');
    const ip = request.socket.remoteAddress;
    const reply = this.replyInCall(
      {
        method: request.method ?? 'GET',
        path: queryAt < 0 ? url : url.slice(0, queryAt),
        headers: request.headers,
        ...(ip === undefined ? {} : { ip }),
      },
      () => {
        const failed = this.finish(errorReply(error), request.headers.origin);
        if (failed.status >= 500) {
          // Logged in the context, with the correlation id of the answer.
          log.error('an http request failed', thrown, {
            provider: this.label,
            method: request.method,
          });
        }
        return failed;
      },
    );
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
   * @throws {DeveloperError} `leyyo.http.reserved-path`, `leyyo.http.invalid-body-limit` for a
   * `bodyLimitBytes` that is not a whole number from 1.
   */
  addRoute(route: HttpProviderRoute): void {
    reservedPath.check(
      reservedPath.belowOf(this.contextPath, route.path),
      route,
      `${this.label}.addRoute`,
      route.owner,
    );
    routeBodyLimit.check(route);
    this.mountRoute(route);
    this._paths.add(route);
  }

  /**
   * The answer to a request no route of its method takes, the same on every provider: a static
   * file (`httpStatic`); else, when the path has routes of other methods, `OPTIONS` answers 204
   * and any other method 405 (`MethodNotAllowedError`), both with `Allow` (server-42, server-25);
   * else 404 (`RouteNotFoundError`). With the security and CORS headers. A CORS preflight was
   * answered before (`preflight`); an `OPTIONS` route of the path (`@Options`) answers before the
   * 204 (server-395); `HEAD` finds its own route (`@Head`), else the `GET` route of a path, before
   * it gets here. The order of an `OPTIONS` request: the preflight, the route, the 204.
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
    return this.replyInCall(
      ip === undefined ? { method, path, headers } : { method, path, headers, ip },
      () => this._unmatchedAnswer(method, path, headers),
      started,
    );
  }

  /**
   * Answers a request outside a route in a call context of its own, like a route's call (server-387,
   * server-410): a 404 or 405, a CORS preflight, a refused request target, a body that could not
   * be read before the route ran. The caller's correlation id when it is well-formed, else a new
   * one, goes in the header and in the error body (`answer` runs in the context); the metrics
   * count the answer without a route (`route=""`) and the access log writes it.
   * @param request - The request.
   * @param request.method - Its method.
   * @param request.path - Its path as it came, without the query.
   * @param request.headers - Its headers.
   * @param request.ip - The client's address, for the access log.
   * @param answer - Makes the answer, in the context.
   * @param started - When the request came (`performance.now()`); now when left out.
   */
  protected replyInCall(
    request: {
      readonly method: string;
      readonly path: string;
      readonly headers: RequestHeaders;
      readonly ip?: string;
    },
    answer: () => HttpReply,
    started: number = performance.now(),
  ): HttpReply {
    const given = correlation.fromHeaders(request.headers);
    const run = (): HttpReply => this._inCall(request, answer(), started);
    return given === undefined
      ? asl.run('http', run)
      : asl.run('http', run, { correlationId: given });
  }

  /** The correlation header, the metrics and the access log of `replyInCall`, in its context. */
  private _inCall(
    request: { readonly method: string; readonly path: string; readonly ip?: string },
    reply: HttpReply,
    started: number,
  ): HttpReply {
    const { method, path, ip } = request;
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

  /**
   * The raw path that takes a request path (`addRawPath`): the longest prefix that is the path
   * or a parent of it; `undefined` when none does, which costs nothing on a server without one.
   */
  protected rawPathOf(path: string): HttpRawPath | undefined {
    if (this._rawPaths.size === 0) {
      return undefined;
    }
    let found: HttpRawPath | undefined;
    let length = 0;
    for (const [prefix, raw] of this._rawPaths) {
      if (
        prefix.length > length &&
        path.startsWith(prefix) &&
        (path.length === prefix.length || path[prefix.length] === '/')
      ) {
        found = raw;
        length = prefix.length;
      }
    }
    return found;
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
   * the client closes the connection before `res` finished, never after a written answer and never
   * when the server closes it (`releaseSignals`).
   */
  protected signalOf(res: ServerResponse): AbortSignal {
    const controller = new AbortController();
    this._watchedClients.add(res);
    res.once('close', () => {
      if (this._watchedClients.delete(res) && !res.writableFinished) {
        controller.abort(new ClientGoneError());
      }
    });
    return controller.signal;
  }

  /**
   * Called right before the server closes the connections itself (the end of the drain time): the
   * signals of the running calls no longer abort, so the outgoing calls of their handlers are not
   * cut by a deploy; the client did not leave.
   */
  protected releaseSignals(): void {
    this._watchedClients.clear();
  }

  /**
   * Whether the server hides a route from its main port (an internal route beside an internal
   * port). A call run inside the process (`httpServer.dispatch`) never reaches such a route: it
   * comes from a request of the main port. A server with one port leaves it out.
   */
  servesApart?(route: HttpProviderRoute): boolean;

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

provider.defineArea<HttpServerProvider>({
  area: 'http-server',
  base: HttpServerProvider,
  // The host refuses a server attached after it mounted the routes (record-39).
  onAttach: (server) => {
    httpServerAttachWatch.added(server);
  },
});
