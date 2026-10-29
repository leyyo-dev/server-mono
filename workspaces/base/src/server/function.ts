import { lifecycle } from '@leyyo/core';
import { errorReply, RouteNotFoundError } from './errors.ts';
import {
  HttpServerProvider,
  type HttpAddress,
  type HttpProviderRoute,
  type HttpReply,
  type HttpRequest,
} from './provider.ts';
import { HttpRouter } from './router.ts';

/** A request a function platform hands over, before its route is known. */
export type FunctionRequest = Omit<HttpRequest, 'params'>;

/**
 * Base of the HTTP servers of function platforms (AWS Lambda, Azure Functions, ...) and of the
 * in-memory server of tests: there is no port; every call of the platform is one request,
 * answered through the same routes, input pipeline and answers as a listening server.
 */
export abstract class HttpFunctionProvider<N = undefined> extends HttpServerProvider<N> {
  readonly #router = new HttpRouter();

  /** Registers a route; called for every route before `listen`. */
  addRoute(route: HttpProviderRoute): void {
    this.#router.add(route);
  }

  /** There is nothing to listen on; the platform calls the function. */
  listen(): Promise<HttpAddress> {
    return Promise.resolve({ host: 'function', port: 0 });
  }

  /** There is nothing to close; the platform ends the process when it wants. */
  close(): Promise<void> {
    return Promise.resolve();
  }

  /** Answers one request through the routes; 404 when none matches. */
  dispatch(request: FunctionRequest): Promise<HttpReply> {
    const found = this.#router.match(request.method, request.path);
    if (found === undefined) {
      return Promise.resolve(
        errorReply(new RouteNotFoundError({ method: request.method, path: request.path })),
      );
    }
    return found.route.handle({ ...request, params: found.params });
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
