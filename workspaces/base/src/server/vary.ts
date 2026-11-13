/**
 * Joins the values of the `Vary` header of an answer, so a part of the server that adds one
 * (CORS `Origin`, compression `Accept-Encoding`, the versions of a route `Accept`) never drops
 * another's.
 */
export interface VaryHeader {
  /**
   * The names of every value, each once (case-insensitive), in the order met:
   * `merge('Origin', 'Accept')` is `Origin, Accept`; `*` alone wins. `undefined` without names.
   */
  merge(...values: readonly (string | readonly string[] | undefined)[]): string | undefined;
}

class VaryHeaderImpl implements VaryHeader {
  merge(...values: readonly (string | readonly string[] | undefined)[]): string | undefined {
    const names = new Map<string, string>();
    for (const value of values.flat()) {
      for (const name of (value ?? '').split(',')) {
        const trimmed = name.trim();
        if (trimmed !== '' && !names.has(trimmed.toLowerCase())) {
          names.set(trimmed.toLowerCase(), trimmed);
        }
      }
    }
    if (names.has('*')) {
      return '*';
    }
    return names.size === 0 ? undefined : [...names.values()].join(', ');
  }
}

/** Joins `Vary` values: `varyHeader.merge(reply.headers['Vary'], 'Accept-Encoding')`. */
export const varyHeader: VaryHeader = new VaryHeaderImpl();
