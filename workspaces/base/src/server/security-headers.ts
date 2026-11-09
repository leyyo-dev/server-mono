import { DeveloperError } from '@leyyo/core';
import helmet, { type HelmetOptions } from 'helmet';

/** `true` for helmet's defaults, or helmet's own options. */
export type SecurityHeadersOptions = true | Readonly<HelmetOptions>;

/**
 * The security headers of every answer (HSTS, `nosniff`, frame options, referrer policy, CSP,
 * ...), taken from helmet once at startup, so they follow helmet's defaults as it evolves.
 */
export class SecurityHeaders {
  /** The headers, written on every answer. */
  readonly headers: Readonly<Record<string, string>>;

  /** @throws {DeveloperError} `leyyo.http.security-headers` when helmet refuses the options. */
  constructor(options: SecurityHeadersOptions) {
    const headers = new Map<string, string>();
    const res = {
      setHeader(name: string, value: string | number | readonly string[]): void {
        headers.set(name, Array.isArray(value) ? value.join(', ') : String(value));
      },
      removeHeader(name: string): void {
        headers.delete(name);
      },
    };
    let failure: unknown;
    try {
      helmet(options === true ? {} : options)({} as never, res as never, (e?: unknown) => {
        failure = e;
      });
    } catch (e) {
      failure = e;
    }
    if (failure !== undefined) {
      throw DeveloperError.from(failure, 'helmet refused the security header options', {
        $code: 'leyyo.http.security-headers',
        hint: 'securityHeaders is true or the options of helmet; helmet checks them and refused these (the cause says which).',
        fix: "Fix the option the cause names, as helmet's documentation gives it, e.g. .http({ securityHeaders: { frameguard: { action: 'deny' } } }), or use securityHeaders: true for helmet's defaults.",
      });
    }
    this.headers = Object.freeze(Object.fromEntries(headers));
  }
}
