import { correlation, DeveloperError } from '@leyyo/core';

/**
 * Cross-origin requests from browsers (`.http({ cors })`); off without it, as an API gateway in
 * front usually answers them.
 */
export interface CorsOptions {
  /**
   * The origins that may call (`https://app.example.com`), `'*'` for any, or a check. There is
   * no default, so no origin is allowed by accident.
   */
  readonly origins: '*' | readonly string[] | ((origin: string) => boolean);
  /** Methods a preflight allows; `GET, POST, PUT, PATCH, DELETE` by default. */
  readonly methods?: readonly string[];
  /** Request headers a preflight allows; by default the ones the browser asks for. */
  readonly headers?: readonly string[];
  /** Response headers the browser may read; the correlation header by default. */
  readonly exposeHeaders?: readonly string[];
  /** Cookies and credentials go along; not with `origins: '*'`. */
  readonly credentials?: boolean;
  /** How long a browser keeps a preflight answer. */
  readonly maxAgeSeconds?: number;
}

/** Headers as providers hold them, names in lower case. */
export type RequestHeaders = Readonly<Record<string, string | readonly string[] | undefined>>;

const DEFAULT_METHODS: readonly string[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

const first = (value: string | readonly string[] | undefined): string | undefined =>
  typeof value === 'string' ? value : value?.[0];

/**
 * Answers preflights and writes the CORS headers of answers, by the options of the server.
 * @see Fetch Standard (CORS)
 */
export class CorsPolicy {
  private readonly _options: CorsOptions;

  /** @throws {DeveloperError} `leyyo.http.cors-credentials-any-origin`. */
  constructor(options: CorsOptions) {
    if (options.credentials === true && options.origins === '*') {
      throw new DeveloperError(
        'leyyo.http.cors-credentials-any-origin',
        "CORS credentials need named origins, not '*'",
        {
          hint: "Browsers refuse a credentialed answer whose Access-Control-Allow-Origin is '*'; credentials need the origins named.",
          fix: "Name the origins: .http({ cors: { origins: ['https://app.example.com'], credentials: true } }), or leave credentials out for '*'.",
        },
      );
    }
    this._options = options;
  }

  /**
   * The answer to a preflight (`OPTIONS` with `Access-Control-Request-Method`), or `undefined`
   * for any other request. A refused origin gets the answer without CORS headers.
   */
  preflight(method: string, headers: RequestHeaders): Record<string, string> | undefined {
    if (
      method.toUpperCase() !== 'OPTIONS' ||
      headers['access-control-request-method'] === undefined
    ) {
      return undefined;
    }
    const out: Record<string, string> = { Vary: 'Origin, Access-Control-Request-Headers' };
    if (!this._allow(first(headers['origin']), out)) {
      return out;
    }
    out['Access-Control-Allow-Methods'] = (this._options.methods ?? DEFAULT_METHODS).join(', ');
    const asked = first(headers['access-control-request-headers']);
    const allowed = this._options.headers?.join(', ') ?? asked;
    if (allowed !== undefined && allowed !== '') {
      out['Access-Control-Allow-Headers'] = allowed;
    }
    if (this._options.maxAgeSeconds !== undefined) {
      out['Access-Control-Max-Age'] = String(this._options.maxAgeSeconds);
    }
    return out;
  }

  /** The CORS headers of an answer to a request from `origin`. */
  answer(origin: string | undefined): Record<string, string> {
    const out: Record<string, string> = { Vary: 'Origin' };
    if (!this._allow(origin, out)) {
      return out;
    }
    const expose =
      this._options.exposeHeaders ?? (correlation.header === undefined ? [] : [correlation.header]);
    if (expose.length > 0) {
      out['Access-Control-Expose-Headers'] = expose.join(', ');
    }
    return out;
  }

  /** Writes the origin (and credentials) headers when `origin` may call. */
  private _allow(origin: string | undefined, out: Record<string, string>): boolean {
    if (origin === undefined) {
      return false;
    }
    const { origins, credentials } = this._options;
    const isAllowed =
      origins === '*'
        ? true
        : typeof origins === 'function'
          ? origins(origin)
          : origins.includes(origin);
    if (!isAllowed) {
      return false;
    }
    out['Access-Control-Allow-Origin'] = origins === '*' ? '*' : origin;
    if (credentials === true) {
      out['Access-Control-Allow-Credentials'] = 'true';
    }
    return true;
  }
}
