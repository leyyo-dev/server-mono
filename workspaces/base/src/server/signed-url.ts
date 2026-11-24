import {
  type AnyClass,
  BaseError,
  config,
  defineCheck,
  DeveloperError,
  getFqn,
  type HandlerContext,
} from '@leyyo/core';
import type { DataProtection, Protector } from '@leyyo/protect';
import { SignedUrlConfig } from '../config/signed-url.config.ts';
import { UrlSignatureExpiredError } from './errors/url-signature-expired.error.ts';
import { UrlSignatureInvalidError } from './errors/url-signature-invalid.error.ts';
import { UrlSignatureMissingError } from './errors/url-signature-missing.error.ts';
import { HTTP_REQUEST, httpServer } from './server.ts';

/** The query parameter that carries the signature of a link. */
const SIGNATURE = 'signature';

/** The purpose of the signatures of links, with the key ring of `@leyyo/protect`. */
const PURPOSE = 'leyyo.http.signed-url';

/**
 * The key under which `@leyyo/protect` keeps its `dataProtection` on `globalThis`
 * (`DATA_PROTECTION_KEY`); read there, so the package is an optional peer that is never imported.
 */
const DATA_PROTECTION = Symbol.for('@leyyo/protect/protection');

/** The FQNs of the errors of `Protector.verify`, told apart by FQN (the package is not imported). */
const EXPIRED = 'leyyo.protect.ProtectedPayloadExpiredError';
const REFUSED = [
  'leyyo.protect.ProtectedPayloadInvalidError',
  'leyyo.protect.ProtectionKeyNotFoundError',
  'leyyo.protect.ProtectionKeyRevokedError',
];

/** A value of a link: a path parameter or a query parameter; a list repeats the parameter. */
export type SignedUrlValue =
  string | number | boolean | bigint | readonly (string | number | boolean | bigint)[];

/**
 * The route of a link: its controller and method (`[NewsletterController, 'unsubscribe']`), or
 * their name, the controller's FQN or class name and the method joined by a dot
 * (`'velo.notification.NewsletterController.unsubscribe'`, `'NewsletterController.unsubscribe'`).
 */
export type SignedRouteTarget<C extends AnyClass = AnyClass> =
  string | readonly [C, keyof InstanceType<C> & string];

/** A route of a link, its method as plain text. */
type RouteRef = string | readonly [AnyClass, string];

/** How a signed link is made. */
export interface SignedUrlOptions {
  /** The moment after which the link is refused (`UrlSignatureExpiredError`). */
  readonly expiresAt?: Date | string;
  /** How long from now the link is taken, in milliseconds. */
  readonly ttlMs?: number;
  /**
   * What is written before the path (`https://api.velo.example`); over
   * `SERVER_SIGNED_URL_BASE_URL`. Never part of the signature.
   */
  readonly baseUrl?: string;
}

/** A request as the check of a signed link reads it: its full path and its parsed query. */
interface SignedRequest {
  readonly path: string;
  readonly query: Readonly<Record<string, string | readonly string[]>>;
}

/**
 * Signed links to the application's own routes, like `signedRoute` / `temporarySignedRoute` of
 * Laravel: a link that a route of `@Signed` takes without a token (e-mail verification, password
 * reset, unsubscribe). The signature is an HMAC-SHA256 of the path (context path included) and the
 * query in canonical order, made with the key ring of `@leyyo/protect` (purpose
 * `leyyo.http.signed-url`), so its keys rotate and can be revoked; the end of a link is inside the
 * signature. The host is not signed: a link holds behind any gateway that keeps the path.
 */
export interface SignedRoutes {
  /** The query parameter of the signature: `signature`. */
  readonly param: string;
  /**
   * A signed link to a route mounted on the HTTP server: the parameters named in its path
   * (`:email`) fill the path, the others go into the query in canonical order (a list repeats the
   * parameter), `undefined` ones are left out, then `signature`. Absolute with a base URL (`baseUrl`,
   * `SERVER_SIGNED_URL_BASE_URL`), else a path.
   * @throws {DeveloperError} `leyyo.http.signed-url.no-protection` without `@leyyo/protect` set up,
   * `leyyo.http.signed-url.unknown-route` for a route that is not mounted,
   * `leyyo.http.signed-url.ambiguous-route` for a name of several routes,
   * `leyyo.http.signed-url.missing-param` for a path parameter without a value,
   * `leyyo.http.signed-url.reserved-param` for a parameter named `signature`, and those of
   * `Protector.sign` (`leyyo.protect.invalid-expiry`, `leyyo.protect.not-ready`).
   * @see RFC 3986 2.1
   * @see RFC 2104
   */
  url<C extends AnyClass>(
    route: SignedRouteTarget<C>,
    params?: Readonly<Record<string, SignedUrlValue | undefined>>,
    options?: SignedUrlOptions,
  ): string;
  /**
   * Checks the signature of a request (its full path and parsed query); `@Signed` calls it.
   * @throws {UrlSignatureMissingError} 403 without `signature`; {UrlSignatureInvalidError} 403
   * for a wrong one; {UrlSignatureExpiredError} 403 after its end; {DeveloperError}
   * `leyyo.http.signed-url.no-protection`.
   */
  verify(request: SignedRequest): void;
}

class SignedRoutesImpl implements SignedRoutes {
  readonly param = SIGNATURE;

  url<C extends AnyClass>(
    route: SignedRouteTarget<C>,
    params: Readonly<Record<string, SignedUrlValue | undefined>> = {},
    options: SignedUrlOptions = {},
  ): string {
    const target: RouteRef = typeof route === 'string' ? route : [route[0], route[1]];
    const protector = this._protector(this._label(target));
    const template = this._pathOf(target);
    const used = new Set<string>();
    const path = template
      .split('/')
      .map((segment) => {
        if (!segment.startsWith(':')) {
          return segment;
        }
        const name = segment.slice(1);
        const value = params[name];
        if (value === undefined || Array.isArray(value)) {
          throw new DeveloperError(
            'leyyo.http.signed-url.missing-param',
            `The signed link of ${this._label(target)} needs one value of :${name}`,
            {
              route: this._label(target),
              param: name,
              path: template,
              hint: 'A path parameter is one segment of the link; it cannot be left out or repeated.',
              fix: `signedRoutes.url(route, { ${name}: ... }).`,
            },
          );
        }
        used.add(name);
        return String(value);
      })
      .join('/');
    const query: Record<string, string[]> = {};
    for (const [name, value] of Object.entries(params)) {
      if (name === SIGNATURE) {
        throw new DeveloperError(
          'leyyo.http.signed-url.reserved-param',
          `A signed link cannot have a parameter named ${SIGNATURE}`,
          {
            route: this._label(target),
            hint: `The query parameter ${SIGNATURE} carries the signature of the link.`,
            fix: 'Give the parameter another name.',
          },
        );
      }
      if (value === undefined || used.has(name)) {
        continue;
      }
      const values: readonly (string | number | boolean | bigint)[] =
        typeof value === 'object' ? value : [value];
      query[name] = values.map((v) => String(v));
    }
    // The path of the link is the canonical one, so it is never decoded otherwise.
    const canonical = this._canonical(path, query);
    if (canonical === undefined) {
      throw new DeveloperError(
        'leyyo.http.signed-url.invalid-path',
        `The path of the signed link of ${this._label(target)} cannot be read`,
        {
          route: this._label(target),
          path,
          hint: 'The path is signed in its canonical form, which decodes every part of it; a % that does not start an escape (%20, %2F, ...) cannot be decoded.',
          fix: 'Write a % of the route path or of a path parameter value as %25, e.g. encodeURIComponent(value), or leave it out of the path.',
        },
      );
    }
    const { ttlMs, expiresAt } = options;
    const signature = protector.sign(canonical.data, {
      ...(ttlMs === undefined ? {} : { ttlMs }),
      ...(expiresAt === undefined ? {} : { expiresAt }),
    });
    const base = options.baseUrl ?? this._baseUrl();
    const link = `${canonical.path}?${canonical.query === '' ? '' : `${canonical.query}&`}${SIGNATURE}=${signature}`;
    return base === undefined ? link : `${base.replace(/\/+$/, '')}${link}`;
  }

  verify(request: SignedRequest): void {
    const given = request.query[SIGNATURE];
    if (given === undefined) {
      throw new UrlSignatureMissingError({ path: request.path });
    }
    const protector = this._protector(request.path);
    const rest: Record<string, readonly string[]> = {};
    for (const [name, value] of Object.entries(request.query)) {
      if (name !== SIGNATURE) {
        rest[name] = typeof value === 'string' ? [value] : value;
      }
    }
    const canonical = this._canonical(request.path, rest);
    if (typeof given !== 'string' || canonical === undefined) {
      throw new UrlSignatureInvalidError({ path: request.path });
    }
    try {
      protector.verify(canonical.data, given);
    } catch (e) {
      const name = e instanceof BaseError ? getFqn(e.constructor) : undefined;
      if (name === EXPIRED) {
        throw UrlSignatureExpiredError.from(e, {
          path: request.path,
          expiredAt: (e as BaseError).params['expiredAt'],
        });
      }
      if (name !== undefined && REFUSED.includes(name)) {
        throw UrlSignatureInvalidError.from(e, { path: request.path });
      }
      throw e;
    }
  }

  /**
   * The canonical form of a path and a query, signed and checked: every path segment decoded and
   * encoded again (RFC 3986, `!'()*` too), a trailing slash dropped (the router ignores it), the
   * query's pairs sorted by name, then value, and encoded the same way; `undefined` for a path that
   * is not valid percent-encoding. A path parameter holding `/` (`%2F`) is checked only on a
   * provider that keeps the path encoded.
   */
  private _canonical(
    path: string,
    query: Readonly<Record<string, readonly string[]>>,
  ): { readonly path: string; readonly query: string; readonly data: string } | undefined {
    let segments: string[];
    try {
      segments = path.split('/').map((s) => this._encode(decodeURIComponent(s)));
    } catch {
      return undefined;
    }
    let canonicalPath = segments.join('/');
    if (canonicalPath.length > 1 && canonicalPath.endsWith('/')) {
      canonicalPath = canonicalPath.slice(0, -1);
    }
    const pairs = Object.entries(query).flatMap(([name, values]) =>
      values.map((value) => [this._encode(name), this._encode(value)] as const),
    );
    pairs.sort(([n1, v1], [n2, v2]) => this._order(n1, n2) || this._order(v1, v2));
    const canonicalQuery = pairs.map(([name, value]) => `${name}=${value}`).join('&');
    return {
      path: canonicalPath,
      query: canonicalQuery,
      data: canonicalQuery === '' ? canonicalPath : `${canonicalPath}?${canonicalQuery}`,
    };
  }

  /** Percent-encodes everything but the unreserved characters of RFC 3986. */
  private _encode(text: string): string {
    return encodeURIComponent(text).replaceAll(
      /[!'()*]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    );
  }

  /** Orders two texts by their UTF-16 code units, the same on every machine. */
  private _order(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
  }

  /** The full path of the route, context path included. */
  private _pathOf(route: RouteRef): string {
    const label = this._label(route);
    const found = httpServer.controllerRoutes.filter((r) => {
      if (typeof route !== 'string') {
        return r.owner === route[0] && r.member === route[1];
      }
      const dot = route.lastIndexOf('.');
      const owner = route.slice(0, dot);
      return (
        r.member === route.slice(dot + 1) && (owner === getFqn(r.owner) || owner === r.owner.name)
      );
    });
    const paths = [...new Set(found.map((r) => `${r.owner.name}.${r.member} ${r.path}`))];
    const [first] = found;
    if (first === undefined) {
      throw new DeveloperError(
        'leyyo.http.signed-url.unknown-route',
        `${label} is no mounted route; a signed link needs one`,
        {
          route: label,
          hint: 'A signed link is made from the path of a route the HTTP server serves, known once the controllers are mounted (when the application is ready).',
          fix: "Name a method of a controller with @Get(...): signedRoutes.url([NewsletterController, 'unsubscribe'], ...) or 'NewsletterController.unsubscribe', after the start.",
        },
      );
    }
    if (paths.length > 1) {
      throw new DeveloperError(
        'leyyo.http.signed-url.ambiguous-route',
        `${label} names more than one route`,
        {
          route: label,
          routes: paths,
          hint: 'Two controllers of the same class name have a method of this name.',
          fix: "Name the route by the controller's FQN or pass the class: [NewsletterController, 'unsubscribe'].",
        },
      );
    }
    return first.path;
  }

  /** The route as text, for errors. */
  private _label(route: RouteRef): string {
    return typeof route === 'string' ? route : `${route[0].name}.${route[1]}`;
  }

  /** `SERVER_SIGNED_URL_BASE_URL`, when the config is loaded and has it. */
  private _baseUrl(): string | undefined {
    return config.isLoaded ? config.get(SignedUrlConfig).baseUrl : undefined;
  }

  /**
   * The protector of the links, from `@leyyo/protect` when it is installed, imported by the
   * application and its key ring loaded.
   * @throws {DeveloperError} `leyyo.http.signed-url.no-protection`.
   */
  private _protector(target: string): Protector {
    const found = (globalThis as Record<symbol, unknown>)[DATA_PROTECTION] as
      DataProtection | undefined;
    if (found?.isReady !== true) {
      throw new DeveloperError(
        'leyyo.http.signed-url.no-protection',
        'Signed links need the key ring of @leyyo/protect',
        {
          target,
          hint: 'A link is signed with a key of the ring of @leyyo/protect, so the keys rotate and can be revoked; without it nothing could be signed or checked.',
          fix: "npm i @leyyo/protect\nimport { dataProtection } from '@leyyo/protect';\ndataProtection.configure({ store: new EntityKeyStore() }); // PROTECT_MASTER_KEYS in the secrets",
        },
      );
    }
    return found.forPurpose(PURPOSE);
  }
}

/** Signed links to the application's own routes: `signedRoutes.url([C, 'm'], params, options)`. */
export const signedRoutes: SignedRoutes = new SignedRoutesImpl();

const signedDef = defineCheck({
  fqn: 'leyyo.http.Signed',
  contexts: ['http'],
  // The signature is the call's credential: a signed route needs no other security.
  tags: ['security'],
  failure: UrlSignatureInvalidError,
  callback: (ctx: HandlerContext): boolean => {
    const request = ctx.find(HTTP_REQUEST);
    if (request === undefined) {
      return false;
    }
    signedRoutes.verify(request);
    return true;
  },
});

/**
 * Takes only signed links (`signedRoutes.url`) on a route or every route of a controller:
 * `@Signed()`. A call without `signature` is refused with `UrlSignatureMissingError`, a wrong one
 * with `UrlSignatureInvalidError`, an expired one with `UrlSignatureExpiredError` (all 403),
 * before the input is read. A call that did not come over HTTP is refused. It is the route's
 * security (tag `security`): a signed route needs no `@Public` or other security middleware.
 */
export const Signed = signedDef.factory(() => signedDef.decorate());
