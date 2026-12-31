import {
  BaseError,
  backgroundWork,
  config,
  developerWarnings,
  lifecycle,
  logger,
} from '@leyyo/core';
import { ServerConfig } from '../config/server.config.ts';
import { type BodySource, readBody } from './body.ts';
import { DeferredWork } from './deferred-work.ts';
import { errorReply } from './errors.ts';
import { nodeRuntime } from './node-runtime.ts';
import {
  HttpServerProvider,
  replyPayload,
  type HttpAddress,
  type HttpProviderRoute,
  type HttpReply,
  type HttpRequest,
  type HttpServerOptions,
} from './provider.ts';
import { requestTarget } from './request-target.ts';
import { HttpRouter, type RouteMatch } from './router.ts';
import { bufferReply, withoutStream } from './stream.ts';
import { FQN } from '../leyyo/namespace.ts';

const log = logger.named(FQN.of('HttpFunctionProvider'));

/** A request a function platform hands over, before its route is known (`OPTIONS` included). */
export type FunctionRequest = Omit<HttpRequest, 'params' | 'method'> & { readonly method: string };

/**
 * A request a function platform hands over with its body not read yet (server-490): `dispatch`
 * reads `bodySource` once the route is known, within the route's limits (`bodyLimitsOf`: its
 * upload fields, the size of each file), as a listening server does; a request no route takes is
 * answered without reading it.
 */
export type UnreadFunctionRequest = Omit<FunctionRequest, 'body' | 'rawBody' | 'files'> & {
  /** The body as the platform gave it: whole, or as a stream. */
  readonly bodySource: BodySource;
  /** Whether the platform already decompressed the body (`BodyLimits.isDecoded`). */
  readonly isBodyDecoded?: boolean;
};

/**
 * Base of the HTTP servers of function platforms (AWS Lambda, Azure Functions, ...) and of the
 * in-memory server of tests: there is no port; every call of the platform is one request,
 * answered through the same routes, input pipeline and answers as a listening server.
 */
export abstract class HttpFunctionProvider<N = undefined> extends HttpServerProvider<N> {
  private readonly _router = new HttpRouter();
  /** Whether an invocation was answered; the platform runs one provider per process. */
  private _isWarm = false;
  private readonly _internalPort: number | undefined;
  private _isPortToldOf = false;

  protected constructor(tech: string, name: string | undefined, options: HttpServerOptions = {}) {
    super(tech, name, options);
    this._internalPort = options.internalPort;
  }

  /**
   * Registers a route; an internal one (`HttpProviderRoute.isInternal`) with an internal port set
   * is left out: the platform has one entry, so the route would be reachable from outside although
   * the setup asks to hide it. It answers 404, and the developer is told once
   * (`leyyo.http.internal.port.unserved`).
   */
  override addRoute(route: HttpProviderRoute): void {
    if (!this.servesApart(route)) {
      super.addRoute(route);
      return;
    }
    if (this._isPortToldOf) {
      return;
    }
    this._isPortToldOf = true;
    developerWarnings.warn(
      'leyyo.http.internal.port.unserved',
      `${this.tech} has no internal port, so the internal routes are not served (${route.method} ${route.path}, ...)`,
      {
        provider: this.tech,
        path: route.path,
        hint: 'An internal port (SERVER_INTERNAL_PORT, .http({ internalPort })) hides the internal routes, the probes and metrics, from the main port. This platform has one entry point, so they could only be served to everyone; they answer 404 instead.',
        fix: 'Leave the internal port out where the application runs on this platform; the internal routes are then served on its one entry, so close them in front of it.',
      },
    );
  }

  /** An internal route with an internal port set: no entry of the platform serves it. */
  override servesApart(route: HttpProviderRoute): boolean {
    return route.isInternal === true && this.shouldHideInternal && this._hasInternalPort();
  }

  /** Whether an internal port hides the internal routes; not on the server of tests. */
  protected readonly shouldHideInternal: boolean = true;

  private _hasInternalPort(): boolean {
    return (
      this._internalPort !== undefined ||
      (config.isLoaded && config.get(ServerConfig).internalPort !== undefined)
    );
  }

  /**
   * Registers a route with the framework, after `addRoute` checked it. An `@EventStream` route is
   * warned of (`leyyo.http.event.stream.buffered`): the platform cannot send its events as they
   * come, so its answer is read to its end, and an endless one is stopped after
   * `requestTimeoutMs` with `StreamBufferTimeoutError` (504).
   */
  protected mountRoute(route: HttpProviderRoute): void {
    this._router.add(route);
    if (
      route.isEventStream === true &&
      this.shouldBufferStreams &&
      this.shouldWarnOfBufferedStreams
    ) {
      developerWarnings.warn(
        'leyyo.http.event.stream.buffered',
        `${this.tech} cannot send the events of ${route.method} ${route.path} as they come`,
        {
          provider: this.tech,
          path: route.path,
          hint: 'A function platform answers a call once, so an @EventStream route is read to its end; an endless one is stopped after requestTimeoutMs with a 504.',
          fix: 'Serve event streams from a listening server (NodeHttpProvider, ExpressProvider, FastifyProvider), or answer once (leave @EventStream out).',
        },
      );
    }
  }

  /**
   * Whether `mountRoute` warns of an `@EventStream` route; the in-memory server of tests does
   * not, as its streams end.
   */
  protected readonly shouldWarnOfBufferedStreams: boolean = true;

  /**
   * Whether `dispatch` reads a streamed answer (`@EventStream`, a file) to its end before it
   * returns it. A platform that sends a body as it comes (a `ReadableStream` of a fetch
   * `Response`) sets `false`: `dispatch` then returns the reply with its `stream`, and the
   * provider sends the chunks as they come; `@EventStream` routes are not warned of.
   */
  protected readonly shouldBufferStreams: boolean = true;

  /**
   * There is nothing to listen on; the platform calls the function. Warns once when the platform
   * runs an older Node.js than Leyyo needs (`nodeRuntime`, `leyyo.server.platform.node`).
   */
  listen(): Promise<HttpAddress> {
    nodeRuntime.check(this.tech);
    return Promise.resolve({ host: 'function', port: 0 });
  }

  /** There is nothing to close; the platform ends the process when it wants. */
  close(): Promise<void> {
    return Promise.resolve();
  }

  /**
   * Collects the work one call defers (`asl.defer`, `backgroundWork.defer` of `@leyyo/core`), so
   * its answer waits for it before the platform gets it: `run` answers the call, then `settle`
   * waits. For a platform with no `waitUntil` (AWS Lambda, Azure Functions, Cloud Run functions),
   * which freezes or throttles the instance once the function returned, so that work would stop
   * half done (Lambda resumes it at the next call of the instance, if there is one).
   */
  protected deferredWork(): DeferredWork {
    return new DeferredWork(this.tech);
  }

  /**
   * Waits for all the deferred work of the process, at most `limitMs`; `0` waits for nothing. One
   * long work holds every call that waits here, so a provider waits with `deferredWork` instead;
   * this stays for the providers built on it.
   */
  protected async settleDeferred(limitMs: number): Promise<void> {
    if (limitMs <= 0) {
      return;
    }
    const isSettled = await backgroundWork.settleWithin(limitMs);
    if (!isSettled) {
      log.warn('deferred work is still running when the function answers; it is left', {
        provider: this.tech,
        pending: backgroundWork.pending,
        limitMs,
      });
    }
  }

  /**
   * Answers one request through the routes, with the security and CORS headers; a preflight
   * when CORS is on; a static file (`httpStatic`) or 404 when no route matches; 400 for a path
   * parameter that is not valid percent-encoding and for a path `requestTarget` refuses. The body
   * of an `UnreadFunctionRequest` is read once the route is known, so its form is read within the
   * route's limits; a body that cannot be read is answered with its error (413, 400).
   */
  async dispatch(request: FunctionRequest | UnreadFunctionRequest): Promise<HttpReply> {
    const started = performance.now();
    const preflight = this.preflight(request.method, request.headers);
    if (preflight !== undefined) {
      return this.replyInCall(outsideOf(request), () => preflight, started);
    }
    let found: RouteMatch | undefined;
    try {
      requestTarget.check(request.path);
      found = this._router.match(request.method, request.path);
    } catch (e) {
      return this.replyInCall(
        outsideOf(request),
        () => this.finish(errorReply(e), request.headers['origin']),
        started,
      );
    }
    const faas =
      request.faas === undefined ? undefined : { ...request.faas, isColdStart: !this._isWarm };
    if (faas !== undefined) {
      this._isWarm = true;
    }
    if (found === undefined) {
      // A platform without streams answers a static file read to its end.
      const unmatched = await this.unmatchedReply(
        request.method,
        request.path,
        request.headers,
        request.ip,
      );
      return withoutBody(
        request.method,
        this.shouldBufferStreams
          ? await bufferReply(unmatched)
          : request.method === 'HEAD'
            ? withoutStream(unmatched)
            : unmatched,
      );
    }
    let read: FunctionRequest;
    try {
      // A request whose body is read already goes on at once: no `await` for it (server-532).
      if ('bodySource' in request) {
        read = await this._readOf(request, found.route);
      } else {
        const given = this.bodyOnRoute?.(request, found.route) ?? request;
        read = given instanceof Promise ? await given : given;
      }
    } catch (e) {
      return withoutBody(
        request.method,
        this.replyInCall(
          outsideOf(request),
          () => this.finish(errorReply(BaseError.cast(e)), request.headers['origin']),
          started,
        ),
      );
    }
    const answered = await found.route.handle({
      ...read,
      method: found.route.method,
      params: found.params,
      ...(faas === undefined ? {} : { faas }),
    });
    // A HEAD request never reads the stream of its GET route: the head alone. An answer without
    // a stream has nothing to read to its end: no `await` for it (server-532).
    const reply =
      request.method === 'HEAD'
        ? withoutStream(answered)
        : this.shouldBufferStreams && answered.stream !== undefined
          ? await bufferReply(answered, { timeoutMs: this.requestTimeoutMs })
          : answered;
    return withoutBody(request.method, this.finish(reply, request.headers['origin']));
  }

  /**
   * The request with its body as `route` takes it, for a request whose body is read already: as it
   * is without this method. The in-memory server of tests hands the body of a `@StreamBody` route on as a
   * stream here.
   */
  protected bodyOnRoute?(
    request: FunctionRequest,
    route: HttpProviderRoute,
  ): FunctionRequest | Promise<FunctionRequest>;

  /** The request with its body read within the limits of `route`, when it is not read yet. */
  private async _readOf(
    request: UnreadFunctionRequest,
    route: HttpProviderRoute,
  ): Promise<FunctionRequest> {
    const { bodySource, isBodyDecoded, ...rest } = request;
    const read = await readBody(bodySource, rest.headers, {
      ...this.bodyLimitsOf(route),
      ...(isBodyDecoded === true ? { isDecoded: true } : {}),
    });
    return {
      ...rest,
      body: read.body,
      ...(read.raw === undefined ? {} : { rawBody: read.raw }),
      ...(read.stream === undefined ? {} : { bodyStream: read.stream }),
      files: read.files,
    };
  }
}

/**
 * What an answer outside a route reads of its request, in a call context of its own (server-410);
 * made only for such an answer, never for a request a route takes (server-532).
 */
function outsideOf(request: FunctionRequest | UnreadFunctionRequest): {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly ip?: string;
} {
  return {
    method: request.method,
    path: request.path,
    headers: request.headers,
    ...(request.ip === undefined ? {} : { ip: request.ip }),
  };
}

/**
 * The answer of a `HEAD` request without its body (a `GET` route answered it), as `node:http`
 * drops it on a server; its headers stay, with the media type and the length of the body.
 * @see RFC 9110 9.3.2
 */
function withoutBody(method: string, reply: HttpReply): HttpReply {
  const payload = method === 'HEAD' ? replyPayload(reply) : undefined;
  if (payload === undefined) {
    return reply;
  }
  // The media type and the length the GET answer would have, as RFC 9110 asks of a HEAD answer.
  const length =
    typeof payload.content === 'string'
      ? Buffer.byteLength(payload.content)
      : payload.content.byteLength;
  return {
    ...reply,
    headers: {
      ...reply.headers,
      'Content-Type': payload.contentType,
      'Content-Length': String(length),
    },
    body: undefined,
  };
}

/**
 * Starts the application once, on the first call of a function (its cold start): config,
 * bootstrap, routes. Later calls, and calls that come while it starts, wait for the same start
 * (`lifecycle.startOnce()` of `@leyyo/core`); a failed start answers its error to every later call,
 * and the platform starts a new environment for it. The platform's handler calls it.
 */
export function startFunction(): Promise<void> {
  return lifecycle.startOnce();
}
