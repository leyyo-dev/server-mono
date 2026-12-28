import {
  CALL_REQUEST,
  DeveloperError,
  HandlerContext,
  MiddlewareDef,
  pipeline,
  registry,
  type AnyClass,
  type DecoratorRef,
} from '@leyyo/core';
import { HTTP_REQUEST } from '@leyyo/common-http';
import type { HttpRequest } from './provider.ts';

/**
 * How the main thread authenticates a route of an isolated controller before its worker starts,
 * as the record of the controller keeps it (`leyyo extract` writes it from the source, the worker
 * builds the same from the class for `lazyRecords.verify`). Only the parts of the route's chain
 * that need the security provider: the rest of its rules run in the worker on the caller the main
 * thread verified. Left out when none of them stands on the route or its class.
 */
export interface RecordedSecurity {
  /**
   * The schemes of the `@Authenticate` of the route: that of its method, else that of its class
   * (unless `@Public` on the method drops it); `[]` for the provider's defaults.
   */
  readonly authenticate?: readonly string[];
  /** `@LoadPermissions` on the method, or on the class unless `@Public` on the method drops it. */
  readonly loadPermissions?: true;
  /** `@Public` on the method (drops the app's and the class's) or on the class (drops the app's). */
  readonly opens?: 'method' | 'class';
}

/** The tag of the middleware that authenticates the caller (`@Authenticate` of `@leyyo/security`). */
const AUTHENTICATES = 'authenticates';
/** The tag of the middleware that loads the caller's grants (`@LoadPermissions`). */
const LOADS_GRANTS = 'loads-grants';
/** The tag of a decorator that opens a route (`@Public`). */
const OPENS = 'opens-security';
/** The tag of the middleware that reads the caller of an open route (`@ReadCaller`). */
const READS_CALLER = 'reads-caller';
/** Headers that carry credentials by their definition (RFC 9110 11.6.2, 11.7.2). */
const CREDENTIAL_HEADERS: readonly string[] = ['authorization', 'proxy-authorization'];

/**
 * The security of the routes of isolated controllers on the main thread (common-1683): the
 * security provider, its keys and its IAM stay on the main thread, so the caller is authenticated
 * there, its grants loaded, before a worker starts; only the verified caller crosses into the
 * worker (`isolatedCodec` of `@leyyo/core`: never the token), with the request stripped of what
 * the authentication read. A refused caller never starts a worker.
 * @internal
 */
export interface IsolatedCaller {
  /** The record of the security of `member` of a loaded isolated controller (`RecordedSecurity`). */
  recordOf(cls: AnyClass, member: string): RecordedSecurity | undefined;
  /**
   * Authenticates the call of an isolated route in the active context of the call: the schemes
   * of the route or of the app (`@Authenticate`), then its grants (`@LoadPermissions`); a route
   * without authentication reads the caller when the call carries credentials (`@ReadCaller` of
   * the app). Writes the caller into the context and answers the request without the headers
   * and query values the authentication read, nor the credential headers.
   * @throws {BaseError} the refusal (401, 403) of the security middleware;
   * `DeveloperError` `leyyo.http.isolated-no-security` when the route needs authentication and no
   * security package defines it.
   */
  authenticate(
    request: Omit<HttpRequest, 'signal' | 'files'>,
    security: RecordedSecurity | undefined,
    where: { readonly controller: string; readonly member: string; readonly route: string },
  ): Promise<Omit<HttpRequest, 'signal' | 'files'>>;
}

class IsolatedCallerImpl implements IsolatedCaller {
  /** A stand-in class per controller, named as it: the middleware read `ctx.host.name`. */
  private readonly _hosts = new Map<string, AnyClass>();

  recordOf(cls: AnyClass, member: string): RecordedSecurity | undefined {
    const on = (tag: string, m: string | undefined): { options: unknown } | undefined =>
      registry.decoratorsOf(cls, { tags: [tag] }).find((e) => e.member === m);
    const isMethodOpen = on(OPENS, member) !== undefined;
    const isClassOpen = on(OPENS, undefined) !== undefined;
    const authenticate =
      on(AUTHENTICATES, member) ?? (isMethodOpen ? undefined : on(AUTHENTICATES, undefined));
    const loads =
      on(LOADS_GRANTS, member) ?? (isMethodOpen ? undefined : on(LOADS_GRANTS, undefined));
    const opens = isMethodOpen ? 'method' : isClassOpen ? 'class' : undefined;
    if (authenticate === undefined && loads === undefined && opens === undefined) {
      return undefined;
    }
    return {
      ...(authenticate === undefined
        ? {}
        : { authenticate: [...((authenticate.options as readonly string[] | undefined) ?? [])] }),
      ...(loads === undefined ? {} : { loadPermissions: true as const }),
      ...(opens === undefined ? {} : { opens }),
    };
  }

  async authenticate(
    request: Omit<HttpRequest, 'signal' | 'files'>,
    security: RecordedSecurity | undefined,
    where: { readonly controller: string; readonly member: string; readonly route: string },
  ): Promise<Omit<HttpRequest, 'signal' | 'files'>> {
    const isAppOpen = security?.opens !== undefined;
    const appAuthenticate = isAppOpen ? undefined : this._appMiddleware(AUTHENTICATES);
    const appGrants = isAppOpen ? undefined : this._appMiddleware(LOADS_GRANTS);
    // The schemes of the route, else those of the app's `@Authenticate`.
    const authenticate =
      security?.authenticate === undefined
        ? appAuthenticate === undefined
          ? undefined
          : { options: appAuthenticate.options }
        : { options: security.authenticate };
    const isLoad = security?.loadPermissions === true || appGrants !== undefined;
    const read = { headers: new Set<string>(), query: new Set<string>() };
    const watched = {
      ...request,
      files: {},
      headers: this._watch(request.headers, read.headers),
      query: this._watch(request.query, read.query),
    } as HttpRequest;
    const ctx = new HandlerContext({
      context: 'http',
      host: this._hostOf(where.controller),
      member: where.member,
      raw: undefined,
    });
    ctx.setLocal(HTTP_REQUEST, watched);
    ctx.setLocal(CALL_REQUEST, watched);
    if (authenticate !== undefined) {
      await this._enforce(this._defOf(AUTHENTICATES, where), ctx, authenticate.options);
      if (isLoad) {
        await this._enforce(this._defOf(LOADS_GRANTS, where), ctx, undefined);
      }
    } else {
      // An open route still reads a caller that sends credentials (`@ReadCaller`); never refuses.
      for (const m of pipeline.middleware.filter((p) => p.def.tags.includes(READS_CALLER))) {
        await this._enforce(m.def, ctx, m.options);
      }
    }
    return this._stripped(request, read);
  }

  /** The request without what the authentication read and without the credential headers. */
  private _stripped(
    request: Omit<HttpRequest, 'signal' | 'files'>,
    read: { readonly headers: ReadonlySet<string>; readonly query: ReadonlySet<string> },
  ): Omit<HttpRequest, 'signal' | 'files'> {
    const isRead = (name: string): boolean =>
      read.headers.has(name) || CREDENTIAL_HEADERS.includes(name.toLowerCase());
    const headers = Object.fromEntries(
      Object.entries(request.headers).filter(([name]) => !isRead(name)),
    );
    const query = Object.fromEntries(
      Object.entries(request.query).filter(([name]) => !read.query.has(name)),
    );
    return { ...request, headers, query };
  }

  /** `target` whose property reads by name go into `into`. */
  private _watch<T extends object>(target: T, into: Set<string>): T {
    return new Proxy(target, {
      get: (t, key, receiver) => {
        if (typeof key === 'string') {
          into.add(key);
        }
        return Reflect.get(t, key, receiver) as unknown;
      },
    });
  }

  /** The middleware of the app's pipeline with the tag; `undefined` without one. */
  private _appMiddleware(tag: string): { readonly options: unknown } | undefined {
    return pipeline.middleware.find((m) => m.def.tags.includes(tag));
  }

  /**
   * The one definition of the tag.
   * @throws {DeveloperError} `leyyo.http.isolated-no-security` when no package defines it.
   */
  private _defOf(
    tag: string,
    where: { readonly controller: string; readonly route: string },
  ): DecoratorRef {
    const [def] = registry.definitions({ tags: [tag] });
    if (def === undefined) {
      throw new DeveloperError(
        'leyyo.http.isolated-no-security',
        `${where.route} of the isolated controller ${where.controller} needs a caller, but no security package is loaded`,
        {
          controller: where.controller,
          route: where.route,
          tag,
          hint: 'The record of the route says it authenticates its caller; the main thread does it before the worker starts, with the security middleware of the application (@leyyo/security), which is not loaded.',
          fix: 'Import @leyyo/security in the application and attach its provider, or run leyyo extract again if the route lost its security.',
        },
      );
    }
    return def;
  }

  /** Runs a check of the security middleware: `false` and a thrown error refuse the call. */
  private async _enforce(def: DecoratorRef, ctx: HandlerContext, options: unknown): Promise<void> {
    if (def instanceof MiddlewareDef) {
      await (def as MiddlewareDef<unknown, 'check'>).$leyyo.enforce(ctx, options);
    }
  }

  /** The stand-in host of a controller, named as its class. */
  private _hostOf(fqn: string): AnyClass {
    let host = this._hosts.get(fqn);
    if (host === undefined) {
      const name = fqn.slice(fqn.lastIndexOf('.') + 1);
      // The middleware name their messages by the class (`ctx.host.name`).
      const named = class {
        /** The FQN of the isolated controller it stands for. */
        readonly controller = fqn;
      };
      Object.defineProperty(named, 'name', { value: name });
      host = named;
      this._hosts.set(fqn, host);
    }
    return host;
  }
}

/**
 * The security of isolated routes on the main thread.
 * @internal
 */
export const isolatedCaller: IsolatedCaller = new IsolatedCallerImpl();
