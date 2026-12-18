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
  /** Per part of the path, whether it is a `:param`, for the order of `compareRoutePaths`. */
  readonly shape: readonly boolean[];
  readonly names: readonly string[];
  /**
   * The parts of the path, `:param` ones as they are; a case-sensitive route is matched by them,
   * without running its pattern (V8 compiles a pattern at its first run, server-562).
   */
  readonly parts: readonly string[];
  /** Its place in the order of the routes, set when the index is built. */
  rank: number;
}

/**
 * A node of the index of a method's routes, by the parts of their paths: a fixed part by its
 * upper case (a case-insensitive route matches it in any case), every `:param` as one child.
 */
interface IndexNode {
  /** Made at the first fixed child, as `ends` at the first route: most nodes have one or none. */
  fixed: Map<string, IndexNode> | undefined;
  param: IndexNode | undefined;
  /** The routes whose path ends here. */
  ends: CompiledRoute[] | undefined;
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
 * The order of two route paths by specificity, for `Array.prototype.sort` (stable, so paths of one
 * specificity keep the order they were added in): compared part by part from the left, a fixed
 * part before a `:param` at the same place, so `/categories/all` comes before
 * `/categories/:category` whichever was added first; paths of other lengths go shorter first. A
 * trailing slash is ignored. The own router keeps its routes in this order and the Express provider
 * adds them to Express in it; Fastify's router (find-my-way) lets the fixed part win on its own, so
 * every provider answers alike.
 * @param a - A route path with `:param` parts.
 * @param b - Another one.
 * @returns A negative number when `a` comes first, a positive one when `b` does, else 0.
 */
export function compareRoutePaths(a: string, b: string): number {
  return compareShapes(shapeOf(a), shapeOf(b));
}

/** Per part of a route path, whether it is a `:param`; empty parts (a trailing slash) are left out. */
function shapeOf(path: string): boolean[] {
  return path
    .split('/')
    .filter((part) => part !== '')
    .map((part) => part.startsWith(':'));
}

/** `compareRoutePaths` on the shapes of two paths, so a router splits each path once. */
function compareShapes(left: readonly boolean[], right: readonly boolean[]): number {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index++) {
    const order = Number(left[index] === true) - Number(right[index] === true);
    if (order !== 0) {
      return order;
    }
  }
  // Paths of other lengths never match one request; ordering them by length keeps the order total,
  // so `/bikes` between `/bikes/:id` and `/bikes/count` cannot leave the sort inconsistent.
  return left.length - right.length;
}

/**
 * Finds the route of a request, for providers without a router of their own (`node:http`,
 * function platforms). Paths have `:param` segments; a trailing slash is ignored. Routes are kept
 * in the order of `compareRoutePaths`, so the most specific route that matches answers, never the
 * one added first. Results are cached per router, also "no route", so a repeated request skips the
 * patterns.
 */
export class HttpRouter {
  private readonly _routes: CompiledRoute[] = [];
  /** Results by `method:path`; `null` is a request without a route. */
  private readonly _matches = new RecentCache<RouteMatch | null>(CACHE_SIZE);
  /** Whether a route matches in any case (`HttpProviderRoute.isCaseInsensitive`). */
  private _hasCaseInsensitive = false;
  /** The index of the routes by method, built at the first search after an add (server-532). */
  private _index: Map<string, IndexNode> | undefined;

  /** Whether no route was added. */
  get isEmpty(): boolean {
    return this._routes.length === 0;
  }

  /**
   * Adds a route at its place by specificity (`compareRoutePaths`); cached results are dropped,
   * since the new route may match them.
   */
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
    // A case-insensitive route (server-26) matches its fixed parts in any case; a parameter
    // keeps the case it came in, as the capture holds the request's own characters.
    const flags = route.isCaseInsensitive === true ? 'i' : '';
    this._hasCaseInsensitive ||= flags !== '';
    // At its place by a binary search, after the routes it ties with: the order a stable sort
    // gave, without sorting every route again on each add (server-533: start grew per route).
    const shape = shapeOf(route.path);
    let low = 0;
    let high = this._routes.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      const at = this._routes[middle];
      if (at !== undefined && compareShapes(at.shape, shape) <= 0) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    this._routes.splice(low, 0, {
      route,
      pattern: new RegExp(`^${source}/?$`, flags),
      names,
      shape,
      parts: route.path.split('/'),
      rank: 0,
    });
    this._matches.clear();
    this._index = undefined;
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

  /**
   * The methods with a route for `path`, in the order they were added: for the
   * `Allow` header of a 405 and of `OPTIONS` (server-42). Malformed percent-encoding in a path
   * parameter does not matter here; only the patterns are run.
   */
  methodsOf(path: string): string[] {
    const methods = new Set(
      this._routes.filter(({ pattern }) => pattern.test(path)).map(({ route }) => route.method),
    );
    return [...methods];
  }

  /**
   * The path with the fixed parts of the route that takes it written as the route has them, when
   * that route is case-insensitive: `/ORDERS/All/7` → `/orders/all/7` for `/orders/all/:id`; the
   * parameters and a trailing slash stay as they came. The route is the one of the method (`match`),
   * else the first whose path matches (a 405 or `OPTIONS` of the path); any other path is returned
   * as it is, at once when no route is case-insensitive. A provider whose framework matches
   * case-sensitively rewrites the request with it before its router runs.
   * @param method - The method of the request.
   * @param path - The path without the query, as it came.
   */
  casedPath(method: string, path: string): string {
    if (!this._hasCaseInsensitive) {
      return path;
    }
    let route: HttpProviderRoute | undefined;
    try {
      route = this.match(method, path)?.route;
    } catch {
      // A parameter that is not valid percent-encoding: the framework answers it as it does.
      return path;
    }
    route ??= this._routes.find(({ pattern }) => pattern.test(path))?.route;
    if (route?.isCaseInsensitive !== true) {
      return path;
    }
    const own = route.path.split('/');
    return path
      .split('/')
      .map((part, index) => {
        const fixed = own[index];
        return fixed === undefined || fixed.startsWith(':') ? part : fixed;
      })
      .join('/');
  }

  /**
   * Runs the patterns of the method's routes; `HEAD` falls back to the `GET` route of the path,
   * as on Express and Fastify (server-25): its answer is sent without the body.
   */
  private _find(method: string, path: string): RouteMatch | undefined {
    const found = this._findOf(method, path);
    return found === undefined && method === 'HEAD' ? this._findOf('GET', path) : found;
  }

  /**
   * The first route of the method, in their order, whose pattern takes the path. Only the routes
   * the index gives for the parts of the path are tried, not every route (server-532: a path not
   * cached ran every pattern, about 27 µs at 200 routes). A case-sensitive candidate is compared
   * part by part (`valuesOf`), as its pattern would; a case-insensitive one runs its pattern.
   */
  private _findOf(method: string, path: string): RouteMatch | undefined {
    const root = this._indexOf(method);
    if (root === undefined) {
      return undefined;
    }
    const candidates: CompiledRoute[] = [];
    this._collect(root, path.split('/'), 0, candidates);
    if (candidates.length > 1) {
      candidates.sort((a, b) => a.rank - b.rank);
    }
    let parts: readonly string[] | undefined;
    for (const candidate of candidates) {
      const { route, pattern, names } = candidate;
      if (route.isCaseInsensitive !== true) {
        parts ??= path.split('/');
        const values = valuesOf(candidate.parts, parts);
        if (values !== undefined) {
          return {
            route,
            params: Object.freeze(
              Object.fromEntries(
                names.map((name, index) => [name, this._decode(values[index] ?? '')]),
              ),
            ),
          };
        }
        continue;
      }
      const found = pattern.exec(path);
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

  /** The index of the method's routes, built again after an add. */
  private _indexOf(method: string): IndexNode | undefined {
    if (this._index === undefined) {
      const index = new Map<string, IndexNode>();
      this._routes.forEach((compiled, rank) => {
        compiled.rank = rank;
        let node = index.get(compiled.route.method);
        if (node === undefined) {
          node = newIndexNode();
          index.set(compiled.route.method, node);
        }
        for (const part of compiled.route.path.split('/')) {
          if (part.startsWith(':')) {
            node.param ??= newIndexNode();
            node = node.param;
          } else {
            const key = part.toUpperCase();
            node.fixed ??= new Map();
            let child = node.fixed.get(key);
            if (child === undefined) {
              child = newIndexNode();
              node.fixed.set(key, child);
            }
            node = child;
          }
        }
        (node.ends ??= []).push(compiled);
      });
      this._index = index;
    }
    return this._index.get(method);
  }

  /**
   * Adds the routes whose paths may take the parts from `at` on: each part goes to the fixed
   * child of its upper case and, when it is not empty, to the `:param` child; a last empty part
   * is the trailing slash every pattern allows.
   */
  private _collect(
    node: IndexNode,
    parts: readonly string[],
    at: number,
    out: CompiledRoute[],
  ): void {
    if (at === parts.length) {
      if (node.ends !== undefined) {
        out.push(...node.ends);
      }
      return;
    }
    const part = parts[at] ?? '';
    if (part === '' && at === parts.length - 1 && node.ends !== undefined) {
      out.push(...node.ends);
    }
    const fixed = node.fixed?.get(part.toUpperCase());
    if (fixed !== undefined) {
      this._collect(fixed, parts, at + 1, out);
    }
    if (part !== '' && node.param !== undefined) {
      this._collect(node.param, parts, at + 1, out);
    }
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

/**
 * The values of the `:param` parts when the parts of a request take the parts of a route, as its
 * pattern would: a fixed part exactly, a `:param` any part that is not empty, and one empty part
 * more at the end (the trailing slash); `undefined` otherwise.
 */
function valuesOf(own: readonly string[], parts: readonly string[]): string[] | undefined {
  const isSlashed = parts.length === own.length + 1 && parts[own.length] === '';
  if (parts.length !== own.length && !isSlashed) {
    return undefined;
  }
  const values: string[] = [];
  for (let index = 0; index < own.length; index++) {
    const expected = own[index] ?? '';
    const part = parts[index] ?? '';
    if (expected.startsWith(':')) {
      if (part === '') {
        return undefined;
      }
      values.push(part);
    } else if (part !== expected) {
      return undefined;
    }
  }
  return values;
}

/** An empty node of the route index. */
function newIndexNode(): IndexNode {
  return { fixed: undefined, param: undefined, ends: undefined };
}

/** Parsed queries by their search part, shared by every caller. */
const queries = new RecentCache<Query>(CACHE_SIZE);

/**
 * The query of a URL's search part: repeated keys become lists; every key is an own property
 * (`__proto__`, `constructor` and `toString` too). Parsed queries are cached; every call gets its
 * own copy, so a caller that changes it never changes another request's query.
 */
export function parseQuery(search: string): Query {
  let query = queries.get(search);
  if (query === undefined) {
    const parsed: Record<string, string | string[]> = {};
    for (const [key, value] of new URLSearchParams(search)) {
      // Own properties only: `constructor`, `toString` or `__proto__` never find (or replace) a
      // value of the prototype.
      const known = Object.hasOwn(parsed, key) ? parsed[key] : undefined;
      Object.defineProperty(parsed, key, {
        value:
          known === undefined ? value : [...(typeof known === 'string' ? [known] : known), value],
        writable: true,
        enumerable: true,
        configurable: true,
      });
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
