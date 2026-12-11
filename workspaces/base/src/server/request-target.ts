import { InvalidPathError } from './errors/invalid-path.error.ts';

/** The scheme and authority of an absolute-form target (`http://host:8040`), before its path. */
const AUTHORITY = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i;

/** A dot segment, as it is or percent-encoded: `.`, `..`, `%2e`, `.%2E`, `%2e%2e`. */
const DOT_SEGMENT = /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i;

/**
 * An origin-form target of characters that `new URL` keeps as they are (RFC 3986 `pchar` but `'`, `/` and
 * `?`; no `#`, no space, quote or bracket it would percent-encode): split by hand.
 */
const PLAIN_TARGET = /^\/[A-Za-z0-9\-._~!$&()*+,;=:@%/?]*$/;

/** The path and the query of a request target. */
export interface TargetParts {
  /** The path without the query, e.g. `/orders/7`. */
  readonly path: string;
  /** The query with its `?` (`?limit=10`), or `''` without one. */
  readonly search: string;
}

/**
 * Checks the target of a request (`req.url`) the same way on every provider, before its route is
 * looked up. Frameworks read paths differently: `new URL` of `node:http` resolves `..`, `%2e%2e`
 * and `\` and reads `//host/x` as a host, Express and Fastify keep them. A path that one provider
 * resolves and another does not would let a rule of a gateway in front (a prefix it refuses, such
 * as `/leyyo/`) be passed around; such a target is never served.
 */
export interface RequestTarget {
  /**
   * Refuses a target whose path has an empty segment (`//`), a backslash or a dot segment (`.`,
   * `..`, also percent-encoded as `%2e`). Its query is not looked at. An absolute-form target
   * (`http://host/path`) is checked by its path; `*` and a target that is not a URL are left to
   * the provider, which refuses the latter.
   * @param target - The request target as it came (`req.url`), or the path of a request.
   * @throws {InvalidPathError} 400.
   */
  check(target: string): void;
  /**
   * The path and the query of a target, as `new URL(target, 'http://localhost')` gives them
   * (`pathname`, `search`). A target of plain characters is split by hand, without `new URL`
   * (about 1 µs a request, server-532); any other goes through `new URL`. Call it after `check`.
   * @param target - The request target as it came (`req.url`).
   */
  split(target: string): TargetParts;
}

class RequestTargetImpl implements RequestTarget {
  check(target: string): void {
    const path = this._pathOf(target);
    if (path === undefined) {
      return;
    }
    if (path.includes('\\') || path.includes('//') || DOT_SEGMENT.test(path)) {
      throw new InvalidPathError();
    }
  }

  split(target: string): TargetParts {
    if (PLAIN_TARGET.test(target)) {
      const at = target.indexOf('?');
      if (at < 0) {
        return { path: target, search: '' };
      }
      // `new URL` gives no search for a bare `?`.
      return {
        path: target.slice(0, at),
        search: at === target.length - 1 ? '' : target.slice(at),
      };
    }
    const url = new URL(target, 'http://localhost');
    return { path: url.pathname, search: url.search };
  }

  /** The path of a target without its query; `undefined` for `*` and what is not a URL. */
  private _pathOf(target: string): string | undefined {
    let path = target;
    if (!target.startsWith('/')) {
      const authority = AUTHORITY.exec(target);
      if (authority === null) {
        return undefined;
      }
      path = target.slice(authority[0].length);
    }
    const end = path.search(/[?#]/);
    return end < 0 ? path : path.slice(0, end);
  }
}

/** Checks request targets: `requestTarget.check(req.url ?? '/')`. */
export const requestTarget: RequestTarget = new RequestTargetImpl();
