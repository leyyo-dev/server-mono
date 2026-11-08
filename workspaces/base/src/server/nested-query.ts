import { parse, stringify } from 'qs';

/** The query of a request as flat keys, as the providers parse it. */
type FlatQuery = Readonly<Record<string, string | readonly string[]>>;

/** The deepest nesting `nested` reads; deeper brackets stay part of the last key. */
const DEPTH = 5;
/** The largest list index read as a list; a larger one becomes an object key. */
const ARRAY_LIMIT = 100;

/**
 * The query with brackets and dots turned into objects and lists by `qs`:
 * `{ 'a[b]': '1', 'c[]': ['2', '3'] }` → `{ a: { b: '1' }, c: ['2', '3'] }`. `__proto__` and the
 * other prototype keys are never set (`allowPrototypes` stays off).
 */
export function nestQuery(query: FlatQuery): Record<string, unknown> {
  return parse(stringify(query, { indices: false }), {
    depth: DEPTH,
    arrayLimit: ARRAY_LIMIT,
    allowDots: true,
  });
}
