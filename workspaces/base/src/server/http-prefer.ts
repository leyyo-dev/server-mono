import { asl, token, type HeaderBag } from '@leyyo/core';

/** The preferences of a call and those the service applied. */
interface PreferState {
  readonly given: ReadonlyMap<string, string>;
  readonly applied: Map<string, string>;
}

/** The state of the active call; set only when the request has a `Prefer` header. */
const STATE = token<PreferState>('leyyo.http.Prefer', { snapshot: 'omit' });

/** The most preferences read from one request; the rest are ignored. */
const MAX_PREFERENCES = 16;

/**
 * The `Prefer` header of a request and the `Preference-Applied` header of its answer: the server
 * reads the client's preferences into the call (`fromInbound`) and answers which ones it applied.
 * It applies `return=minimal` itself: a successful `POST`, `PUT`, `PATCH` or `DELETE` that would
 * answer a JSON body answers without it (`200` becomes `204`, `201` stays with its `Location`).
 * `return=representation` is applied wherever the answer carries its body. A handler applies the
 * others it can: `respond-async` when it queued the work and answers `202 Accepted`,
 * `httpPrefer.apply('respond-async')`. Preferences are hints; one not applied changes nothing.
 * @see RFC 7240 2
 * @see RFC 7240 3
 * @see RFC 7240 4.1
 * @see RFC 7240 4.2
 */
export interface HttpPrefer {
  /** The request header: `Prefer`. */
  readonly header: string;
  /** The answer header: `Preference-Applied`. */
  readonly appliedHeader: string;
  /**
   * The preferences of a `Prefer` value, by lower-case name, with their value (`''` without one;
   * parameters after `;` are dropped); the first of a name wins, at most 16 are read.
   */
  parse(value: string | undefined): Map<string, string>;
  /** Keeps the preferences of an incoming request (any case) in the active call. */
  fromInbound(headers: HeaderBag): void;
  /** Whether the client of the active call prefers `name` (`respond-async`, `return`). */
  has(name: string): boolean;
  /** The value the client gave `name` (`minimal` of `return=minimal`), `''` without one. */
  valueOf(name: string): string | undefined;
  /**
   * Says that the active call applied the client's preference `name` (with the value it gave);
   * a preference the client did not send is ignored, as `Preference-Applied` names only those.
   */
  apply(name: string): void;
  /** The `Preference-Applied` value of the active call (`respond-async, return=minimal`), if any. */
  readonly applied: string | undefined;
}

class HttpPreferImpl implements HttpPrefer {
  readonly header = 'Prefer';
  readonly appliedHeader = 'Preference-Applied';

  parse(value: string | undefined): Map<string, string> {
    const preferences = new Map<string, string>();
    if (value === undefined) {
      return preferences;
    }
    for (const part of value.split(',')) {
      if (preferences.size >= MAX_PREFERENCES) {
        break;
      }
      const [pair = ''] = part.split(';');
      const index = pair.indexOf('=');
      const name = (index < 0 ? pair : pair.slice(0, index)).trim().toLowerCase();
      if (name === '' || preferences.has(name)) {
        continue;
      }
      const raw = index < 0 ? '' : pair.slice(index + 1).trim();
      preferences.set(name, raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw);
    }
    return preferences;
  }

  fromInbound(headers: HeaderBag): void {
    if (!asl.isActive) {
      return;
    }
    const values: string[] = [];
    for (const [key, raw] of Object.entries(headers)) {
      if (key.toLowerCase() === 'prefer' && raw !== undefined) {
        values.push(...[raw].flat());
      }
    }
    if (values.length > 0) {
      asl.set(STATE, { given: this.parse(values.join(',')), applied: new Map() });
    }
  }

  has(name: string): boolean {
    return asl.find(STATE)?.given.has(name.toLowerCase()) ?? false;
  }

  valueOf(name: string): string | undefined {
    return asl.find(STATE)?.given.get(name.toLowerCase());
  }

  apply(name: string): void {
    const state = asl.find(STATE);
    const lower = name.toLowerCase();
    const value = state?.given.get(lower);
    if (state !== undefined && value !== undefined) {
      state.applied.set(lower, value);
    }
  }

  get applied(): string | undefined {
    const state = asl.find(STATE);
    if (state === undefined || state.applied.size === 0) {
      return undefined;
    }
    return [...state.applied].map(([n, v]) => (v === '' ? n : `${n}=${v}`)).join(', ');
  }
}

/** The preferences of the active call: `httpPrefer.has('respond-async')`. */
export const httpPrefer: HttpPrefer = new HttpPreferImpl();
