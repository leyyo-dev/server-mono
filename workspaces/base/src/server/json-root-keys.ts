/**
 * Counts the keys of the root object of a JSON body before it is parsed (nvl-1018): a body of
 * 100,000 keys cost about 25 ms of a blocked event loop (`JSON.parse` 14 ms, then listing its keys
 * 9 ms) only to be refused at `$` for more than `INPUT_MAX_KEYS` keys. The scan reads the bytes
 * once and stops at the first key past the limit: about 75 µs for that body.
 * @internal
 */
export interface JsonRootKeys {
  /**
   * The bytes a body must have before it is scanned, per key the route can take: below it even
   * the worst body of keys costs a parse of about 2 ms, and a body that is no attack pays nothing.
   * Above it the scan costs about 1 ns a byte, a third of a parse.
   */
  readonly bytesPerKey: number;
  /**
   * A stand-in of the body when its root object surely has more than `limit` distinct keys: an
   * object of `limit + 1` of them, each `null`, which the input pipeline refuses at `$` exactly as
   * it refuses the whole body, before it reads a field. `undefined` when the body is within the
   * limit, its root is no object, or the scan cannot tell (a key with an escape it cannot read):
   * the body is then parsed as it is. A body cut short after the keys is refused the same way, as
   * too many keys, instead of as broken JSON.
   */
  standInOf(bytes: Uint8Array, limit: number): Record<string, null> | undefined;
}

/** `"`, `\`, `{`, `}`, `[`, `]`, `,` and the white space before the root. */
const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const OPEN_BRACE = 0x7b;
const CLOSE_BRACE = 0x7d;
const OPEN_BRACKET = 0x5b;
const CLOSE_BRACKET = 0x5d;
const COMMA = 0x2c;

class JsonRootKeysImpl implements JsonRootKeys {
  readonly bytesPerKey = 64;

  standInOf(bytes: Uint8Array, limit: number): Record<string, null> | undefined {
    const keys = this._keysOf(bytes, limit);
    if (keys === undefined || keys.size <= limit) {
      return undefined;
    }
    const standIn: Record<string, null> = {};
    for (const key of keys) {
      // An own property even for `__proto__`, as `JSON.parse` makes it.
      Object.defineProperty(standIn, key, {
        value: null,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return standIn;
  }

  /** The distinct keys of the root object, up to the first past `limit`. */
  private _keysOf(bytes: Uint8Array, limit: number): Set<string> | undefined {
    let index = this._startOf(bytes);
    if (bytes[index] !== OPEN_BRACE) {
      return undefined;
    }
    const keys = new Set<string>();
    const length = bytes.length;
    let depth = 0;
    let isKeyNext = true;
    for (index++; index < length; index++) {
      const byte = bytes[index];
      if (byte === QUOTE) {
        const start = index;
        let hasEscape = false;
        for (index++; index < length; index++) {
          const inner = bytes[index];
          if (inner === BACKSLASH) {
            hasEscape = true;
            index++;
          } else if (inner === QUOTE) {
            break;
          }
        }
        if (depth === 0 && isKeyNext) {
          const key = this._keyOf(bytes, start, index, hasEscape);
          if (key === undefined) {
            return undefined;
          }
          keys.add(key);
          if (keys.size > limit) {
            return keys;
          }
          isKeyNext = false;
        }
      } else if (byte === OPEN_BRACE || byte === OPEN_BRACKET) {
        depth++;
      } else if (byte === CLOSE_BRACE || byte === CLOSE_BRACKET) {
        if (depth === 0) {
          return keys;
        }
        depth--;
      } else if (byte === COMMA && depth === 0) {
        isKeyNext = true;
      }
    }
    return keys;
  }

  /** The index of the first byte that is no white space. */
  private _startOf(bytes: Uint8Array): number {
    let index = 0;
    while (index < bytes.length) {
      const byte = bytes[index];
      if (byte !== 0x20 && byte !== 0x0a && byte !== 0x0d && byte !== 0x09) {
        break;
      }
      index++;
    }
    return index;
  }

  /**
   * The key between the quotes at `start` and `end`: its bytes as Latin-1, which keeps two keys
   * apart exactly when their UTF-8 bytes differ; with an escape, the text JSON makes of it.
   */
  private _keyOf(
    bytes: Uint8Array,
    start: number,
    end: number,
    hasEscape: boolean,
  ): string | undefined {
    const text = Buffer.from(bytes.buffer, bytes.byteOffset + start, end - start + 1);
    if (!hasEscape) {
      return text.toString('latin1', 1, text.length - 1);
    }
    try {
      const key: unknown = JSON.parse(text.toString('utf8'));
      return typeof key === 'string' ? key : undefined;
    } catch {
      return undefined;
    }
  }
}

/**
 * The scan of the keys of a JSON body's root object.
 * @internal
 */
export const jsonRootKeys: JsonRootKeys = new JsonRootKeysImpl();
