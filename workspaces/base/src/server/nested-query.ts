import { LazyModule } from './lazy-module.ts';

/** The query of a request as flat keys, as the providers parse it. */
type FlatQuery = Readonly<Record<string, string | readonly string[]>>;

/** The deepest nesting `nested` reads; deeper brackets stay part of the last key. */
const DEPTH = 5;
/** The largest list index read as a list; a larger one becomes an object key. */
const ARRAY_LIMIT = 100;

/**
 * `qs` (with its ~45 modules), loaded only by a server whose `queryMode` is `nested`: at its start
 * (`preloadNestQuery`), else at the first request.
 */
const qs = new LazyModule(() => import('qs'));

/**
 * The query with brackets and dots turned into objects and lists by `qs`:
 * `{ 'a[b]': '1', 'c[]': ['2', '3'] }` → `{ a: { b: '1' }, c: ['2', '3'] }`. `__proto__` and the
 * other prototype keys are never set (`allowPrototypes` stays off).
 */
export async function nestQuery(query: FlatQuery): Promise<Record<string, unknown>> {
  const { parse, stringify } = qs.loaded ?? (await qs.load());
  return parse(stringify(query, { indices: false }), {
    depth: DEPTH,
    arrayLimit: ARRAY_LIMIT,
    allowDots: true,
  });
}

/** Starts loading `qs` without waiting: the server mounts routes in `nested` query mode. */
export function preloadNestQuery(): void {
  qs.preload();
}
