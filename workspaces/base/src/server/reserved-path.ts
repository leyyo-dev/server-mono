import { type AnyClass, getFqn, setupError } from '@leyyo/core';
import type { HttpMethod } from '@leyyo/common-http';

/** Leyyo's own prefix below the context path: every endpoint Leyyo defines is under it. */
const RESERVED_PREFIX = '/leyyo';

/** Keeps the paths under `/leyyo/` for the endpoints of Leyyo. */
export interface ReservedPath {
  /**
   * Whether a path below the context path is Leyyo's: `/leyyo` itself or under `/leyyo/`, in any
   * case (some frameworks route without it). `/leyyoish` and `/api/leyyo` are not.
   */
  isReserved(path: string): boolean;
  /** The part of a full path below the context path; the path itself when it is not below it. */
  belowOf(contextPath: string, path: string): string;
  /**
   * Refuses a route or an upgrade of the application under Leyyo's prefix (`isReserved`), so it
   * never collides with an endpoint Leyyo defines (`/leyyo/scheduler/...`, `/leyyo/hooks/...`).
   * @param below - The path below the context path.
   * @param route - The method (none for an upgrade) and the full path, for the error.
   * @param route.method - The HTTP method.
   * @param route.path - The full path, context path included.
   * @param target - What added it (a controller's member, `httpServer.addRoute`), for the error.
   * @param owner - The class that serves it; one whose FQN starts with `leyyo.` is Leyyo's own.
   * Without a class it is never Leyyo's.
   * @throws {DeveloperError} `leyyo.http.reserved-path`.
   */
  check(
    below: string,
    route: { readonly method?: HttpMethod; readonly path: string },
    target: string,
    owner?: AnyClass,
  ): void;
}

class ReservedPathImpl implements ReservedPath {
  isReserved(path: string): boolean {
    const lower = path.toLowerCase();
    return lower === RESERVED_PREFIX || lower.startsWith(`${RESERVED_PREFIX}/`);
  }

  belowOf(contextPath: string, path: string): string {
    return contextPath !== '' && (path === contextPath || path.startsWith(`${contextPath}/`))
      ? path.slice(contextPath.length) || '/'
      : path;
  }

  check(
    below: string,
    route: { readonly method?: HttpMethod; readonly path: string },
    target: string,
    owner?: AnyClass,
  ): void {
    // The FQN is read only for a reserved path: reading a missing one fixes it as missing.
    if (
      !this.isReserved(below) ||
      (owner !== undefined && getFqn(owner)?.startsWith('leyyo.') === true)
    ) {
      return;
    }
    const shown = route.method === undefined ? route.path : `${route.method} ${route.path}`;
    throw setupError(
      'leyyo.http.reserved-path',
      `${shown} of ${target} is under ${RESERVED_PREFIX}/, which is reserved for the endpoints of Leyyo; move the route`,
      {
        path: route.path,
        ...(route.method === undefined ? {} : { method: route.method }),
        target,
        hint: `Paths under ${RESERVED_PREFIX}/ belong to the endpoints of Leyyo (health, metrics, ...); a route of the application there could hide one of them.`,
        fix: `Move the route out of ${RESERVED_PREFIX}/, e.g. @Get('/admin/metrics') instead of @Get('${RESERVED_PREFIX}/metrics').`,
      },
    );
  }
}

/** Keeps the paths under `/leyyo/` for the endpoints of Leyyo. */
export const reservedPath: ReservedPath = new ReservedPathImpl();
