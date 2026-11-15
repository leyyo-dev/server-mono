import { InvalidPathError } from './errors/invalid-path.error.ts';
import type { HttpProviderRoute } from './provider.ts';

/** A route found for a request, with its path parameters. */
export interface RouteMatch {
  readonly route: HttpProviderRoute;
  readonly params: Readonly<Record<string, string>>;
}

interface CompiledRoute {
  readonly route: HttpProviderRoute;
  readonly pattern: RegExp;
  readonly names: readonly string[];
}

/** The parsed query of a URL's search part. */
type Query = Record<string, string | readonly string[]>;

/** How many entries a cache keeps; clients choose paths and queries, so it must not grow freely. */
const CACHE_SIZE = 1000;

/**
 * A map that keeps the most recently used entries only. Paths and queries come from clients, so
 * an unbounded cache would let them fill the memory with paths that do not exist.
 */
class RecentCache<V> {
  private readonly _entries = new Map<string, V>();

  constructor(readonly limit: number) {}

  /** Whether `key` is cached; a cached value may be `null`. */
  has(key: string): boolean {
    return this._entries.has(key);
  }

  /** The cached value of `key`, marked as recently used. */
  get(key: string): V | undefined {
    const value = this._entries.get(key);
    if (value !== undefined || this._entries.has(key)) {
      this._entries.delete(key);
      this._entries.set(key, value as V);
    }
    return value;
  }

  /** Caches `value`, dropping the least recently used entry when the cache is full. */
  set(key: string, value: V): void {
    this._entries.delete(key);
    this._entries.set(key, value);
    if (this._entries.size > this.limit) {
      const oldest = this._entries.keys().next();
      if (oldest.done !== true) {
        this._entries.delete(oldest.value);
      }
    }
  }

  /** Removes every entry. */
  clear(): void {
    this._entries.clear();
  }
}

/**
 * Finds the route of a request, for providers without a router of their own (`node:http`,
 * function platforms). Paths have `:param` segments; a trailing slash is ignored. Results are
 * cached per router, also "no route", so a repeated request skips the patterns.
 */
export class HttpRouter {
  private readonly _routes: CompiledRoute[] = [];
  /** Results by `method:path`; `null` is a request without a route. */
  private readonly _matches = new RecentCache<RouteMatch | null>(CACHE_SIZE);

  /** Adds a route; cached results are dropped, since the new route may match them. */
  add(route: HttpProviderRoute): void {
    const names: string[] = [];
    const source = route.path
      .split('/')
      .map((segment) => {
        if (segment.startsWith(':')) {
          names.push(segment.slice(1));
          return '([^/]+)';
        }
        return segment.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
      })
      .join('/');
    this._routes.push({ route, pattern: new RegExp(`^${source}/?$`), names });
    this._matches.clear();
  }

  /**
   * The route of the method and path (without the query), or `undefined`.
   * @param method - The HTTP method of the request.
   * @throws {InvalidPathError} 400 when a path parameter is not valid percent-encoding.
   * @todo The method can be a literal type.
   */
  match(method: string, path: string): RouteMatch | undefined {
    const key = `${method}:${path}`;
    if (this._matches.has(key)) {
      return this._matches.get(key) ?? undefined;
    }
    const match = this._find(method, path);
    this._matches.set(key, match ?? null);
    return match;
  }

  /** Runs the patterns of the method's routes. */
  private _find(method: string, path: string): RouteMatch | undefined {
    for (const { route, pattern, names } of this._routes) {
      const found = route.method === method ? pattern.exec(path) : null;
      if (found !== null) {
        return {
          route,
          params: Object.freeze(
            Object.fromEntries(
              names.map((name, index) => [name, this._decode(found[index + 1] ?? '')]),
            ),
          ),
        };
      }
    }
    return undefined;
  }

  /** A path parameter decoded; malformed percent-encoding is the client's mistake (400). */
  private _decode(raw: string): string {
    try {
      return decodeURIComponent(raw);
    } catch (e) {
      throw InvalidPathError.from(e);
    }
  }
}

/** Parsed queries by their search part, shared by every caller. */
const queries = new RecentCache<Query>(CACHE_SIZE);

/**
 * The query of a URL's search part: repeated keys become lists. Parsed queries are cached; every
 * call gets its own copy, so a caller that changes it never changes another request's query.
 */
export function parseQuery(search: string): Query {
  let query = queries.get(search);
  if (query === undefined) {
    const parsed: Record<string, string | string[]> = {};
    for (const [key, value] of new URLSearchParams(search)) {
      const known = parsed[key];
      parsed[key] =
        known === undefined ? value : [...(typeof known === 'string' ? [known] : known), value];
    }
    query = Object.fromEntries(
      Object.entries(parsed).map(([key, value]) => [
        key,
        typeof value === 'string' ? value : Object.freeze(value),
      ]),
    );
    queries.set(search, query);
  }
  return { ...query };
}
