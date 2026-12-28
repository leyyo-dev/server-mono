import { routeParamNameOf } from './router.ts';
import {
  type AnyClass,
  BaseError,
  config,
  defineCheck,
  DeveloperError,
  getFqn,
  type HandlerContext,
} from '@leyyo/core';
import { randomUUID } from 'node:crypto';
import type { DataProtection, Protector } from '@leyyo/protect';
import { SignedUrlConfig } from '../config/signed-url.config.ts';
import { UrlSignatureExpiredError } from './errors/url-signature-expired.error.ts';
import { UrlSignatureInvalidError } from './errors/url-signature-invalid.error.ts';
import { UrlSignatureMissingError } from './errors/url-signature-missing.error.ts';
import { UrlSignatureUsedError } from './errors/url-signature-used.error.ts';
import { signedLinks } from './signed-links.ts';
import { HTTP_REQUEST, httpServer } from './server.ts';
import { FQN } from '../leyyo/namespace.ts';

/** The query parameter that carries the signature of a link. */
const SIGNATURE = 'signature';

/**
 * The query parameter of a link made for one use: its id and its end in epoch milliseconds,
 * `{uuid}.{ms}`, inside the signature.
 */
const ONCE = 'once';

/** The value of `once`: a UUID and the end of the link. */
const ONCE_VALUE = /^([0-9a-f-]{36})\.(\d{1,15})$/;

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
  /**
   * A link that works once (an e-mail confirmation, a password reset, a magic link): it carries an
   * id inside its signature, and the route marks it used in the store of `signedLinks` before its
   * handler runs. It needs an end (`ttlMs` or `expiresAt`), after which its mark may go.
   */
  readonly once?: boolean;
}

/** What a link that passed `signedRoutes.verify` carries. */
export interface VerifiedLink {
  /** The id of a link made for one use, `undefined` for another link. */
  readonly onceId?: string;
  /** The end of a link made for one use. */
  readonly expiresAt?: Date;
}

/** The options of `@Signed`. */
export interface SignedOptions {
  /**
   * Takes only links made for one use (`once: true` of `signedRoutes.url`), and each once: a link
   * followed again is refused with `UrlSignatureUsedError` (403). Uses the store `main` of
   * `signedLinks`; without one a memory store is made (a developer warning in development and
   * test), elsewhere the route is closed at the start without a reason
   * (`leyyo.server.route.signed.memory`).
   */
  readonly once?: boolean;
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
   * `leyyo.http.signed-url.reserved-param` for a parameter named `signature` or `once`,
   * `leyyo.http.signed-url.once-without-end` for a link made for one use without an end, and those of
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
   * Checks the signature of a request (its full path and parsed query) and gives the id of a link
   * made for one use; `@Signed` calls it and marks that id used.
   * @throws {UrlSignatureMissingError} 403 without `signature`; {UrlSignatureInvalidError} 403
   * for a wrong one; {UrlSignatureExpiredError} 403 after its end; {DeveloperError}
   * `leyyo.http.signed-url.no-protection`.
   */
  verify(request: SignedRequest): VerifiedLink;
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
        if (!segment.startsWith(':') && !segment.startsWith('*')) {
          return segment;
        }
        // A wildcard takes its value as it is: the parts of the rest of the path, with slashes.
        const name = routeParamNameOf(segment);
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
      if (name === SIGNATURE || name === ONCE) {
        throw new DeveloperError(
          'leyyo.http.signed-url.reserved-param',
          `A signed link cannot have a parameter named ${name}`,
          {
            route: this._label(target),
            hint: `The query parameters ${SIGNATURE} and ${ONCE} carry the signature of the link and the id of a link made for one use.`,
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
    const ends = this._endOf(options, this._label(target));
    if (ends !== undefined) {
      query[ONCE] = [`${randomUUID()}.${String(ends.getTime())}`];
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
    // A link for one use ends at the moment its id carries, so its mark goes with it.
    const signature = protector.sign(
      canonical.data,
      ends === undefined
        ? {
            ...(ttlMs === undefined ? {} : { ttlMs }),
            ...(expiresAt === undefined ? {} : { expiresAt }),
          }
        : { expiresAt: ends },
    );
    const base = options.baseUrl ?? this._baseUrl();
    const link = `${canonical.path}?${canonical.query === '' ? '' : `${canonical.query}&`}${SIGNATURE}=${signature}`;
    return base === undefined ? link : `${base.replace(/\/+$/, '')}${link}`;
  }

  verify(request: SignedRequest): VerifiedLink {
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
    const once = request.query[ONCE];
    if (once === undefined) {
      return {};
    }
    // Signed, so made here; anything else would be a forged link that passed, so never taken.
    const found = typeof once === 'string' ? ONCE_VALUE.exec(once) : null;
    if (found?.[1] === undefined || found[2] === undefined) {
      throw new UrlSignatureInvalidError({ path: request.path });
    }
    return { onceId: found[1], expiresAt: new Date(Number(found[2])) };
  }

  /**
   * The end of a link made for one use; `undefined` for another link.
   * @throws {DeveloperError} `leyyo.http.signed-url.once-without-end` without `ttlMs` or
   * `expiresAt`; `leyyo.protect.invalid-expiry` comes from the signing for a wrong one.
   */
  private _endOf(options: SignedUrlOptions, route: string): Date | undefined {
    if (options.once !== true) {
      return undefined;
    }
    if (options.ttlMs !== undefined) {
      return new Date(Date.now() + options.ttlMs);
    }
    if (options.expiresAt !== undefined) {
      return new Date(options.expiresAt);
    }
    throw new DeveloperError(
      'leyyo.http.signed-url.once-without-end',
      `The link of ${route} made for one use has no end`,
      {
        route,
        hint: 'The mark of a used link is kept until the link ends; a link without an end would keep its mark forever.',
        fix: 'signedRoutes.url(route, params, { once: true, ttlMs: 3_600_000 })',
      },
    );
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
    // A route of a lazy controller not loaded yet is known by the FQN of its controller.
    const nameOf = (r: (typeof httpServer.controllerRoutes)[number]): string =>
      r.owner?.name ?? (r.fqn ?? '').slice((r.fqn ?? '').lastIndexOf('.') + 1);
    const found = httpServer.controllerRoutes.filter((r) => {
      if (typeof route !== 'string') {
        return (
          r.member === route[1] &&
          (r.owner === undefined ? r.fqn === getFqn(route[0]) : r.owner === route[0])
        );
      }
      const dot = route.lastIndexOf('.');
      const owner = route.slice(0, dot);
      const fqn = r.owner === undefined ? r.fqn : getFqn(r.owner);
      return r.member === route.slice(dot + 1) && (owner === fqn || owner === nameOf(r));
    });
    const paths = [...new Set(found.map((r) => `${nameOf(r)}.${r.member} ${r.path}`))];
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
          fix: "npm i @leyyo/protect @leyyo/protect-entity\nimport { ProtectEntity } from '@leyyo/protect-entity';\nProtectEntity.create().configure({ store: 'main' }).attach(); // PROTECT_MASTER_KEYS in the secrets",
        },
      );
    }
    return found.forPurpose(PURPOSE);
  }
}

/** Signed links to the application's own routes: `signedRoutes.url([C, 'm'], params, options)`. */
export const signedRoutes: SignedRoutes = new SignedRoutesImpl();

const signedDef = defineCheck<SignedOptions | undefined>({
  fqn: FQN.of('Signed'),
  contexts: ['http'],
  // The signature is the call's credential: a signed route needs no other security, and no
  // security layer either (`secures-itself`: no `leyyo.core.security.none` for it, and
  // `@leyyo/security` asks for no `@Authenticate` in its chain; common-1378). Only routes are
  // signed, never the whole application (`ROUTE_ONLY_TAG` of @leyyo/core, written as its value,
  // which an older core ignores; common-1752).
  tags: ['security', 'secures-itself', 'route-only'],
  failure: UrlSignatureInvalidError,
  callback: async (ctx: HandlerContext, options: SignedOptions | undefined): Promise<boolean> => {
    const request = ctx.find(HTTP_REQUEST);
    if (request === undefined) {
      return false;
    }
    const link = signedRoutes.verify(request);
    if (link.onceId === undefined || link.expiresAt === undefined) {
      // A route for links of one use takes no other link: it could be followed again and again.
      return options?.once !== true;
    }
    // Marked before the handler runs: the link never works twice, also when the handler fails.
    if (!(await signedLinks.consume(link.onceId, link.expiresAt))) {
      throw new UrlSignatureUsedError({ path: request.path });
    }
    return true;
  },
});

/**
 * Takes only signed links (`signedRoutes.url`) on a route or every route of a controller:
 * `@Signed()`. A call without `signature` is refused with `UrlSignatureMissingError`, a wrong one
 * with `UrlSignatureInvalidError`, an expired one with `UrlSignatureExpiredError` (all 403),
 * before the input is read. A call that did not come over HTTP is refused. It is the route's
 * security (tags `security` and `secures-itself`): the signature is the credential of the call,
 * and the route has no user, so it needs no `@Authenticate` and, alone, no `@Public`. On an
 * application that authenticates every route (`pipeline.use(registry.get(Authenticate))`, or
 * `@Authenticate()` on the controller), put `@Public()` of `@leyyo/security` next to it, which
 * drops that `@Authenticate` and never this check; without it the link is asked for a user too
 * and answers 401. On a controller it stays under a method's `@Public()` too (`@leyyo/core`
 * 2.0.277 or later): the signature is checked and no user is asked for; `@Skip` of it is
 * refused, so a route that must be open goes into a controller without it.
 *
 * `@Signed({ once: true })` takes only links made for one use and marks each used in the store of
 * `signedLinks` before the handler runs; a link followed again is refused with
 * `UrlSignatureUsedError` (403). A link made for one use is marked on any signed route, so it never
 * works twice wherever it points.
 */
export const Signed = signedDef.factory((options?: SignedOptions) =>
  signedDef.decorate(options ?? {}),
);
