import { developerWarnings, lifecycle } from '@leyyo/core';
import { errorReply } from './errors.ts';
import { nodeRuntime } from './node-runtime.ts';
import { RouteNotFoundError } from './errors/route-not-found.error.ts';
import {
  HttpServerProvider,
  type HttpAddress,
  type HttpProviderRoute,
  type HttpReply,
  type HttpRequest,
} from './provider.ts';
import { requestTarget } from './request-target.ts';
import { HttpRouter, type RouteMatch } from './router.ts';
import { bufferReply } from './stream.ts';

/** A request a function platform hands over, before its route is known (`OPTIONS` included). */
export type FunctionRequest = Omit<HttpRequest, 'params' | 'method'> & { readonly method: string };

/**
 * Base of the HTTP servers of function platforms (AWS Lambda, Azure Functions, ...) and of the
 * in-memory server of tests: there is no port; every call of the platform is one request,
 * answered through the same routes, input pipeline and answers as a listening server.
 */
export abstract class HttpFunctionProvider<N = undefined> extends HttpServerProvider<N> {
  private readonly _router = new HttpRouter();
  /** Whether an invocation was answered; the platform runs one provider per process. */
  private _isWarm = false;

  /**
   * Registers a route with the framework, after `addRoute` checked it. An `@EventStream` route is
   * warned of (`leyyo.http.event.stream.buffered`): the platform cannot send its events as they
   * come, so its answer is read to its end, and an endless one is stopped after
   * `requestTimeoutMs` with `StreamBufferTimeoutError` (504).
   */
  protected mountRoute(route: HttpProviderRoute): void {
    this._router.add(route);
    if (route.isEventStream === true && this.shouldWarnOfBufferedStreams) {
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
   * Answers one request through the routes, with the security and CORS headers; a preflight
   * when CORS is on; a static file (`httpStatic`) or 404 when no route matches; 400 for a path
   * parameter that is not valid percent-encoding and for a path `requestTarget` refuses.
   */
  async dispatch(request: FunctionRequest): Promise<HttpReply> {
    const preflight = this.preflight(request.method, request.headers);
    if (preflight !== undefined) {
      return preflight;
    }
    let found: RouteMatch | undefined;
    try {
      requestTarget.check(request.path);
      found = this._router.match(request.method, request.path);
    } catch (e) {
      return this.finish(errorReply(e), request.headers['origin']);
    }
    const faas =
      request.faas === undefined ? undefined : { ...request.faas, isColdStart: !this._isWarm };
    if (faas !== undefined) {
      this._isWarm = true;
    }
    if (found === undefined) {
      const file = await this.staticReply(request.method, request.path, request.headers);
      if (file !== undefined) {
        // A platform without streams answers the file read to its end.
        return bufferReply(file);
      }
    }
    const reply =
      found === undefined
        ? errorReply(new RouteNotFoundError({ method: request.method, path: request.path }))
        : await found.route
            .handle({
              ...request,
              method: found.route.method,
              params: found.params,
              ...(faas === undefined ? {} : { faas }),
            })
            .then((r) => bufferReply(r, { timeoutMs: this.timeouts.requestTimeoutMs }));
    return this.finish(reply, request.headers['origin']);
  }
}

const START_KEY = Symbol.for('leyyo.http.function-start');
const slot = globalThis as Record<symbol, Promise<void> | undefined>;

/**
 * Starts the application once, on the first call of a function (its cold start): config,
 * bootstrap, routes. Later calls wait for the same start; a failed start is tried again on the
 * next call. The platform's handler calls it.
 */
export function startFunction(): Promise<void> {
  if (lifecycle.state === 'running') {
    return Promise.resolve();
  }
  slot[START_KEY] ??= lifecycle.start().catch((e: unknown) => {
    slot[START_KEY] = undefined;
    throw e;
  });
  return slot[START_KEY];
}
