import { defineInterceptor, DeveloperError, type HandlerContext } from '@leyyo/core';
import { HTTP_REQUEST, HTTP_RESPONSE } from './server.ts';
import { FQN } from '../leyyo/namespace.ts';

/** The statuses of a redirect. */
export type RedirectStatus = 301 | 302 | 303 | 307 | 308;

/** How a call is sent elsewhere. */
export interface RedirectOptions {
  /**
   * The status: 303 (See Other) after a call that changes something, so the browser loads the
   * new address with GET; 302 after `GET` and `HEAD`. 301 and 308 are permanent, 307 keeps the
   * method and the body.
   */
  readonly status?: RedirectStatus;
  /**
   * Whether the address may be on another site (`https://...`); off by default, so only a path of
   * this site (`/orders/7`) is sent and an address taken from the input never leads away.
   */
  readonly isExternal?: boolean;
}

/** The address of `@Redirect`: fixed, or made from the handler's result and its input. */
export type RedirectLocation<R = never> =
  string | ((result: R, input: unknown) => string | undefined);

/** Sends a call of the HTTP server elsewhere. */
export interface HttpRedirect {
  /**
   * Makes the answer of `ctx` a redirect to `location`: the status and `Location`, no body; a
   * route of `@Render` renders no page then.
   * @throws {DeveloperError} `leyyo.http.redirect.no-answer` outside an HTTP call,
   * `leyyo.http.redirect.invalid-location` for an empty address, one with a control character or
   * whitespace, or one of another site without `isExternal`.
   */
  to(ctx: HandlerContext, location: string, options?: RedirectOptions): void;
}

/** The statuses `@Redirect` accepts. */
const STATUSES: readonly number[] = [301, 302, 303, 307, 308];

/** Control characters (C0, DEL, C1) and whitespace; an address never holds one. */
// eslint-disable-next-line no-control-regex -- control characters are what this rejects
const CONTROL_OR_SPACE = /[\u0000-\u0020\u007f-\u009f]|\s/u;

/** Characters above U+007E, which an address sends percent-encoded. */
const NON_ASCII = /[\u007f-\u{10ffff}]+/gu;

/** The methods after which a redirect is 302; any other is 303 (See Other). */
const SAFE = ['GET', 'HEAD'];

class HttpRedirectImpl implements HttpRedirect {
  to(ctx: HandlerContext, location: string, options: RedirectOptions = {}): void {
    const control = ctx.find(HTTP_RESPONSE);
    if (control === undefined) {
      throw new DeveloperError(
        'leyyo.http.redirect.no-answer',
        'A redirect is only for an HTTP call',
        {
          location,
          hint: 'httpRedirect.to sets the status and Location of the HTTP answer of ctx; a call that came another way (a job, a consumer, GraphQL) has none.',
          fix: 'Call it only in a handler of an HTTP route (@Get, @Post, ...), or use @Redirect on the route method.',
        },
      );
    }
    this._check(location, options);
    const status =
      options.status ?? (SAFE.includes(ctx.find(HTTP_REQUEST)?.method ?? 'GET') ? 302 : 303);
    control.setStatus(status);
    control.setHeader('Location', this._encode(location, options));
  }

  /**
   * The address with every character above U+007E percent-encoded as UTF-8 (`/şehir` →
   * `/%C5%9Fehir`), the escapes it has kept as they are: Node.js refuses a header with a
   * character above U+00FF, and one between U+0080 and U+00FF would be sent as Latin-1, which no
   * browser reads as the address meant. A host is encoded too; URL parsers decode it before IDNA.
   * @see RFC 3986 2.1
   * @see RFC 3987 3.1
   * @throws {DeveloperError} `leyyo.http.redirect.invalid-location` for an address with a lone
   * surrogate, which has no UTF-8 form.
   */
  private _encode(location: string, options: RedirectOptions): string {
    try {
      return location.replace(NON_ASCII, (text) => encodeURIComponent(text));
    } catch {
      // A lone surrogate (URIError): the address has no UTF-8 form.
      throw this._invalid(location, options);
    }
  }

  /**
   * An address the answer may carry: not empty, of this site unless external, and without any
   * control character or whitespace (browsers drop tabs and line breaks, so `/\t/evil.com` would
   * become `//evil.com`); the form left is the one checked for this site.
   */
  private _check(location: string, options: RedirectOptions): void {
    const isPlain = location !== '' && !CONTROL_OR_SPACE.test(location);
    const isLocal =
      location.startsWith('/') && !location.startsWith('//') && !location.startsWith('/\\');
    const isUrl = /^https?:\/\/[^/\\]/i.test(location);
    const isValid =
      isPlain &&
      (isLocal || (options.isExternal === true && isUrl)) &&
      (options.status === undefined || STATUSES.includes(options.status));
    if (!isValid) {
      throw this._invalid(location, options);
    }
  }

  private _invalid(location: string, options: RedirectOptions): DeveloperError {
    return new DeveloperError(
      'leyyo.http.redirect.invalid-location',
      `A redirect goes to a path of this site, or to an http(s) address with isExternal, not '${location}'`,
      {
        location,
        status: options.status,
        isExternal: options.isExternal === true,
        hint: 'An address made from the input could lead the user to another site (an open redirect); only a path of this site (/orders/7) goes by default. The status is 301, 302, 303, 307 or 308.',
        fix: "Redirect to a path ('/orders/7'), or allow another site on purpose: @Redirect('https://pay.example.com', { isExternal: true }).",
      },
    );
  }
}

/** Sends a call elsewhere from a handler: `httpRedirect.to(ctx, '/orders/7')`. */
export const httpRedirect: HttpRedirect = new HttpRedirectImpl();

/** What `@Redirect` records. */
interface RedirectEntry extends RedirectOptions {
  readonly location: RedirectLocation<unknown>;
}

const redirectDef = defineInterceptor<RedirectEntry>({
  fqn: FQN.of('Redirect'),
  contexts: ['http'],
  // A location belongs to its route: `pipeline.use` refuses it (`ROUTE_ONLY_TAG` of @leyyo/core,
  // written as its value, which an older core ignores; common-1752).
  tags: ['route-only'],
});

redirectDef.setCallback(async (ctx, options, call) => {
  const result: unknown = await call();
  const location =
    typeof options.location === 'function' ? options.location(result, ctx.input) : options.location;
  if (location !== undefined) {
    httpRedirect.to(ctx, location, options);
  }
  return result;
});

/**
 * Sends the call elsewhere after the handler: `@Redirect('/orders')`, or to an address made from
 * the result: `@Redirect((r: OrderDto) => \`/orders/${r.id}\`)`, which answers as usual (a page
 * of `@Render`, JSON) when it gives `undefined`. The answer has the status (303 after a call that
 * changes something, else 302; `status` for another) and `Location`, never a body.
 */
export const Redirect = redirectDef.factory(
  <R>(location: RedirectLocation<R>, options: RedirectOptions = {}) =>
    redirectDef.decorate({ ...options, location: location as RedirectLocation<unknown> }),
);
