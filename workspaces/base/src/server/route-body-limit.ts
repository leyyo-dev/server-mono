import { DeveloperError } from '@leyyo/core';

/**
 * Checks the body limit a route is added with (`HttpProviderRoute.bodyLimitBytes`, server-395),
 * before anything of the route is kept.
 * @internal
 */
export interface RouteBodyLimit {
  /**
   * @throws {DeveloperError} `leyyo.http.invalid-body-limit` for a `bodyLimitBytes` that is not a
   * whole number from 1.
   */
  check(route: {
    readonly method: string;
    readonly path: string;
    readonly bodyLimitBytes?: number | undefined;
  }): void;
}

class RouteBodyLimitImpl implements RouteBodyLimit {
  check(route: {
    readonly method: string;
    readonly path: string;
    readonly bodyLimitBytes?: number | undefined;
  }): void {
    const limit = route.bodyLimitBytes;
    if (limit === undefined || (Number.isSafeInteger(limit) && limit >= 1)) {
      return;
    }
    throw new DeveloperError(
      'leyyo.http.invalid-body-limit',
      `${route.method} ${route.path} takes a body limit of a whole number of bytes from 1, not ${String(limit)}`,
      {
        route: `${route.method} ${route.path}`,
        bytes: limit,
        hint: 'A body limit is the largest body the route reads, in bytes; a larger one is answered with 413 before the handler runs.',
        fix: 'Give bodyLimitBytes as a whole number, e.g. 52_428_800 for 50 MiB, or leave it out for the limits of the server.',
      },
    );
  }
}

/**
 * The check of the body limit of an added route.
 * @internal
 */
export const routeBodyLimit: RouteBodyLimit = new RouteBodyLimitImpl();
