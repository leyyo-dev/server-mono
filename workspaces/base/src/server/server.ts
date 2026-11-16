import {
  type AnyClass,
  asl,
  BaseError,
  builtin,
  CALL_REQUEST,
  callEndpointTool,
  callLanguage,
  type CallEndpointInput,
  compileHandler,
  type CompileOptions,
  correlation,
  defineHost,
  DeveloperError,
  Injectable,
  logger,
  OnDrain,
  OnReady,
  propagation,
  provider,
  registry,
  setupError,
  stereotypes,
  token,
  testResets,
  tracing,
} from '@leyyo/core';
import { parseCookie, stringifySetCookie, type Cookies, type SetCookie } from 'cookie';
import {
  joinPath,
  mediaVersion,
  routesOf,
  sourcesOf,
  type FieldSource,
  type HttpFile,
  type HttpMethod,
  type HttpRoute,
  type HttpSource,
} from '@leyyo/common-http';
import { httpBodyWriters, type HttpBodyWriter } from './body-writer.ts';
import { httpErrorFilters, type HttpErrorFilter } from './error-filters.ts';
import { errorReply } from './errors.ts';
import { RouteNotFoundError } from './errors/route-not-found.error.ts';
import { UploadTooLargeError } from './errors/upload-too-large.error.ts';
import { UploadTypeError } from './errors/upload-type.error.ts';
import { faasCall } from './faas-call.ctx.ts';
import { httpCall } from './http-call.ctx.ts';
import type { FunctionRequest } from './function.ts';
import {
  HttpServerProvider,
  type HttpProviderRoute,
  type HttpReply,
  type HttpRequest,
} from './provider.ts';
import { accessLog } from './access-log.ts';
import { httpMaintenance } from './maintenance.ts';
import { RouteMaintenanceError } from './errors/route-maintenance.error.ts';
import { httpServerMetrics } from './metrics.ts';
import { nestQuery } from './nested-query.ts';
import { replyFinisher } from './reply-finish.ts';
import { reservedPath } from './reserved-path.ts';
import { varyHeader } from './vary.ts';
import { HttpRouter, type RouteMatch } from './router.ts';
import { bufferReply, encodeStream, streamFormatOf } from './stream.ts';

/** Sets the status and headers of the answer from a handler or a middleware. */
export interface HttpResponseControl {
  /** The status of a successful answer; errors keep their own. */
  setStatus(status: number): void;
  /** A response header, e.g. `setHeader('Cache-Control', 'no-store')`. */
  setHeader(name: string, value: string): void;
  /**
   * Answers text instead of JSON: the handler returns a string, sent as it is with this media
   * type, e.g. `setContentType('text/plain; version=0.0.4; charset=utf-8')` for Prometheus.
   * Errors are still JSON.
   */
  setContentType(type: string): void;
  /**
   * Sets a cookie in the answer (`Set-Cookie`), e.g.
   * `setCookie('session', id, { httpOnly: true, secure: true, sameSite: 'lax', maxAge: 3600 })`.
   * Setting the same name again replaces it; `maxAge: 0` deletes it in the browser.
   */
  setCookie(name: string, value: string, options?: CookieOptions): void;
}

/** The attributes of a cookie the answer sets (`maxAge` in seconds, as the header has it). */
export type CookieOptions = Readonly<Omit<SetCookie, 'name' | 'value'>>;

/** The request of the running HTTP call, for middleware (e.g. the `Authorization` header). */
export const HTTP_REQUEST = token<HttpRequest>('leyyo.http.Request');
/** The status and headers of the running HTTP call's answer. */
export const HTTP_RESPONSE = token<HttpResponseControl>('leyyo.http.Response');

/** Options of `@Controller`. */
export interface ControllerOptions {
  /**
   * The base path when the class has no `@HttpApi` (a controller without a contract); a function
   * is read when the routes are mounted, after the config is loaded, so the path can come from it:
   * `path: () => config.get(InfraConfig).healthPath`.
   */
  readonly path?: string | (() => string);
}

declare module '@leyyo/core' {
  interface StereotypeMap {
    controller: true;
  }
}

// The registry is global and tests load this module again; the kind is defined once.
if (!stereotypes.has('controller')) {
  stereotypes.define('controller', {
    description: 'A class that serves a contract',
    suffix: 'controller',
    overrides: ['service', 'host'],
  });
}

const controllerDef = builtin('leyyo.http.Controller', () =>
  defineHost<ControllerOptions | undefined>({
    fqn: 'leyyo.http.Controller',
    context: 'http',
    stereotype: 'controller',
  }),
);

/**
 * A class that serves HTTP routes: it extends its contract (`@HttpApi`) or gives its own base
 * path, `@Controller({ path: '/orders' })`. Controllers are injectable.
 */
export const Controller = controllerDef.factory((options?: ControllerOptions) =>
  controllerDef.decorate(options),
);

/** The shape of a route, its path parameters unnamed: `GET /orders/:` for `/orders/:orderId`. */
function shapeOf(method: HttpMethod, path: string): string {
  return `${method} ${path.replaceAll(/:[^/]+/g, ':')}`;
}

/** Methods whose input comes from the query by default; the others read the body. */
const QUERY_METHODS: readonly HttpMethod[] = ['GET', 'DELETE'];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A route ready to answer, with what was worked out at startup. */
interface MountedRoute {
  readonly route: HttpRoute;
  readonly fullPath: string;
  readonly sources: readonly FieldSource[];
  readonly defaultSource: HttpSource;
  readonly plan: ReturnType<typeof compileHandler>;
  /**
   * The error filters of the route, then of its controller (`@ErrorFilter`), then of its body
   * writer.
   */
  readonly filters: readonly HttpErrorFilter[];
  /** Writes the answer in another form than JSON (`httpBodyWriters`); none for JSON. */
  readonly writer: HttpBodyWriter | undefined;
  /** The controller. */
  readonly owner: AnyClass;
  /** Marks the route used: the first call reports it observed on the hub (`callEndpointTool`). */
  readonly observe: () => void;
}

/**
 * The HTTP side of the application: at startup it finds the controllers, compiles their routes
 * once and hands them to the HTTP server provider; for each request it builds the handler's
 * input from the request's parts and turns the result into an answer.
 */
export class HttpServer {
  private _provider: HttpServerProvider | undefined;
  /** The start of the provider, while it runs or once it listens; see `listen`. */
  private _listening: Promise<void> | undefined;
  private _mounted: MountedRoute[] = [];
  private _router = new HttpRouter();
  /** Routes added with `addRoute`, by their shape (`POST /orders-api/graphql`). */
  private _added = new Map<string, HttpProviderRoute>();

  /**
   * The routes mounted so far, with their full paths: the controllers' (one per version), then
   * the added ones.
   */
  get routes(): readonly { readonly method: HttpMethod; readonly path: string }[] {
    return [
      ...this._mounted.map((m) => ({ method: m.route.method, path: m.fullPath })),
      ...[...this._added.values()].map((r) => ({ method: r.method, path: r.path })),
    ];
  }

  /**
   * Adds a route that is not a controller's (a GraphQL endpoint, a document) to the attached
   * HTTP server and to the router, so `dispatch` (bulk) answers it like a controller's route.
   * Called before the server starts; its path is full, context path included.
   * The path below the context path must not be under `/leyyo/` (Leyyo's own endpoints).
   * @throws {DeveloperError} `leyyo.http.no-server` without an HTTP server,
   * `leyyo.http.reserved-path` for a path under `/leyyo/`,
   * `leyyo.http.duplicate-route` for a route added already.
   */
  addRoute(route: HttpProviderRoute): void {
    const server = provider.find(HttpServerProvider);
    if (server === undefined) {
      throw setupError(
        'leyyo.http.no-server',
        `${route.method} ${route.path} needs an HTTP server; attach one, e.g. FastifyProvider.create().attach()`,
        {
          route: `${route.method} ${route.path}`,
          hint: 'httpServer.addRoute hands the route to the HTTP server provider, which must exist when the route is added.',
          fix: 'Attach an HTTP server before adding routes: FastifyProvider.create().attach() (or NodeHttpProvider, ExpressProvider).',
        },
      );
    }
    const path = joinPath(route.path);
    const below = reservedPath.belowOf(server.contextPath, path);
    reservedPath.check(below, route, 'httpServer.addRoute', route.owner);
    const shape = shapeOf(route.method, route.path);
    if (this._added.has(shape)) {
      throw setupError(
        'leyyo.http.duplicate-route',
        `${route.method} ${route.path} is added twice`,
        {
          route: `${route.method} ${route.path}`,
          hint: 'A method and a path find one handler; a second route of the same shape would never be reached.',
          fix: 'Add each route once, or give the second one another path or method.',
        },
      );
    }
    // Reported on the hub like a controller's route: declared now, observed at its first call.
    const endpoint: CallEndpointInput = {
      area: 'http',
      tech: server.tech,
      role: 'server',
      method: route.method,
      target: path,
    };
    callEndpointTool.declare(endpoint);
    const observe = callEndpointTool.observer(endpoint);
    const reported: HttpProviderRoute = {
      ...route,
      handle: (request) => {
        observe();
        return route.handle(request);
      },
    };
    this._added.set(shape, reported);
    this._router.add(reported);
    server.addRoute(reported);
  }

  /**
   * Compiles the routes of every controller (or of `controllers`) and registers them with the
   * attached HTTP server provider. The lifecycle does it when the application gets ready. A route
   * whose path below the context path is under `/leyyo/` is refused unless its controller is
   * Leyyo's (its FQN starts with `leyyo.`).
   * @throws {DeveloperError} `leyyo.http.no-server`, `leyyo.http.reserved-path`,
   * `leyyo.http.duplicate-route`,
   * `leyyo.http.unknown-path-param`, and the errors of `compileHandler`.
   */
  mount(
    options: CompileOptions & { readonly controllers?: readonly AnyClass[] } = {},
  ): HttpServerProvider | undefined {
    const controllers = options.controllers ?? registry.classesBy(controllerDef);
    const server = provider.find(HttpServerProvider);
    if (server === undefined) {
      if (controllers.length > 0) {
        throw setupError(
          'leyyo.http.no-server',
          'There are controllers but no HTTP server; attach one, e.g. FastifyProvider.create().attach()',
          {
            controllers: controllers.map((c) => c.name),
            hint: 'The routes of the controllers are served by an HTTP server provider; without one they would never be reached.',
            fix: "import { FastifyProvider } from '@leyyo/server-fastify';\nFastifyProvider.create().http({ contextPath: 'orders-api' }).attach();\nor NodeHttpProvider, ExpressProvider.",
          },
        );
      }
      return undefined;
    }
    const known = new Map<string, string>(
      [...this._added.keys()].map((shape) => [shape, 'httpServer.addRoute']),
    );
    // The versions of one method and path answer through one route of the provider.
    const groups = new Map<string, MountedRoute[]>();
    for (const cls of controllers) {
      const [host] = registry.decoratorsOf(cls, { def: controllerDef });
      const given = (host?.options as ControllerOptions | undefined)?.path ?? '';
      const read = typeof given === 'function' ? given() : given;
      // A path from config may come without its leading slash: `infra/metrics`.
      const basePath = read === '' || read.startsWith('/') ? read : `/${read}`;
      for (const route of routesOf(cls, basePath)) {
        const fullPath = joinPath(server.contextPath, route.path);
        const shape = shapeOf(route.method, fullPath);
        const where = `${cls.name}.${route.member}`;
        reservedPath.check(route.path, { method: route.method, path: fullPath }, where, cls);
        // An added route has no version: it takes the method and the path in every version.
        const other = known.get(shape) ?? known.get(`${shape} v${String(route.version)}`);
        if (other !== undefined) {
          const named = route.version === 1 ? '' : ` (version ${String(route.version)})`;
          throw setupError(
            'leyyo.http.duplicate-route',
            `${route.method} ${fullPath}${named} is served by both ${other} and ${where}`,
            {
              route: `${route.method} ${fullPath}`,
              version: route.version,
              targets: [other, where],
              hint: 'A method, a path and a version find one handler; two handlers of the same route would leave it unclear which one answers.',
              fix: `Give one of ${other} and ${where} another path, method or version (@Version), or remove one of them.`,
            },
          );
        }
        known.set(`${shape} v${String(route.version)}`, where);
        const mounted = this._mountRoute(route, fullPath, cls, options, where, server.tech);
        this._mounted.push(mounted);
        const group = groups.get(shape);
        if (group !== undefined) {
          group.push(mounted);
          continue;
        }
        const versions: [MountedRoute, ...MountedRoute[]] = [mounted];
        groups.set(shape, versions);
        const providerRoute: HttpProviderRoute = {
          method: route.method,
          path: fullPath,
          owner: cls,
          // Read per request: the later versions of the route join the group after it is built.
          get acceptsUploads(): boolean {
            return versions.some((v) => v.sources.some((f) => f.source === 'upload'));
          },
          isEventStream: mounted.route.eventStream !== undefined,
          handle: (request) => this._handle(versions, request),
        };
        this._router.add(providerRoute);
        server.addRoute(providerRoute);
      }
    }
    this._provider = server;
    return server;
  }

  /**
   * Starts the HTTP server provider (after `mount`) once: a second call while it starts, or after
   * it listens, gets the same start; a failed start is forgotten, so the next call tries again.
   */
  listen(): Promise<void> {
    const server = this._provider;
    if (server === undefined) {
      return Promise.resolve();
    }
    if (this._listening !== undefined) {
      return this._listening;
    }
    const listening = server.listen().then(
      (address) => {
        logger.named('leyyo.http.HttpServer').info('http server listening', {
          provider: server.label,
          port: address.port,
          routes: this._mounted.length,
        });
      },
      (e: unknown) => {
        if (this._listening === listening) {
          this._listening = undefined;
        }
        throw e;
      },
    );
    this._listening = listening;
    return listening;
  }

  /**
   * Answers a request through the mounted routes without a network, with the same input
   * pipeline, policies and answers as a request the provider takes; 404 when no route matches.
   * The path is full, context path included; a path parameter that is not valid percent-encoding
   * answers 400. Used to run requests inside a request (bulk).
   */
  dispatch(request: FunctionRequest): Promise<HttpReply> {
    let found: RouteMatch | undefined;
    try {
      found = this._router.match(request.method, request.path);
    } catch (e) {
      return Promise.resolve(errorReply(e));
    }
    if (found === undefined) {
      return Promise.resolve(
        errorReply(new RouteNotFoundError({ method: request.method, path: request.path })),
      );
    }
    return found.route
      .handle({ ...request, method: found.route.method, params: found.params })
      .then((r) =>
        bufferReply(r, { timeoutMs: this._provider?.timeouts.requestTimeoutMs ?? 300_000 }),
      );
  }

  /**
   * Stops taking requests and waits for the running ones; a start still under way is waited for
   * first, so the server it opens is closed too.
   */
  async close(): Promise<void> {
    const listening = this._listening;
    this._listening = undefined;
    await listening?.catch(() => undefined);
    await this._provider?.close();
  }

  /** Forgets the mounted routes. Only for tests. */
  $testReset(): void {
    this._provider = undefined;
    this._listening = undefined;
    this._mounted = [];
    this._router = new HttpRouter();
    this._added = new Map();
  }

  private _mountRoute(
    route: HttpRoute,
    fullPath: string,
    cls: AnyClass,
    options: CompileOptions,
    where: string,
    tech: string,
  ): MountedRoute {
    const endpoint: CallEndpointInput = {
      area: 'http',
      tech,
      role: 'server',
      method: route.method,
      target: fullPath,
    };
    callEndpointTool.declare(endpoint);
    const defaultSource: HttpSource = QUERY_METHODS.includes(route.method) ? 'query' : 'body';
    const sources =
      route.inputClass === undefined ? [] : this._sourcesOf(route, route.inputClass, where);
    const plan = compileHandler(cls, route.member, options);
    const writer = httpBodyWriters.of({
      owner: cls,
      member: route.member,
      method: route.method,
      path: fullPath,
      hasOutput: plan.output !== undefined,
    });
    return {
      route,
      fullPath,
      sources,
      defaultSource,
      plan,
      writer,
      filters: [...httpErrorFilters.ofRoute(cls, route.member), ...(writer?.filters ?? [])],
      owner: cls,
      observe: callEndpointTool.observer(endpoint),
    };
  }

  /** The source of every field of the input (`sourcesOf`), with the controller in the error. */
  private _sourcesOf(route: HttpRoute, cls: AnyClass, where: string): FieldSource[] {
    try {
      return sourcesOf(route, cls);
    } catch (e) {
      if (e instanceof DeveloperError && e.code === 'leyyo.http.unknown-path-param') {
        throw setupError(e.code, `${e.message}: ${where}`, {
          field: e.params['field'],
          path: route.path,
          target: where,
          hint: 'A @Path field is read from a parameter of the route path with the same name; this path has none.',
          fix: `Add :${String(e.params['field'])} to the path of ${where}, or move the field to the query or the body (@Query, @Body).`,
        });
      }
      throw e;
    }
  }

  /**
   * Answers a request with the version of the route it names (`mediaVersion.pick`); a version the
   * route does not have is answered by its first version's call, with its error (415, 406).
   */
  private async _handle(
    versions: readonly [MountedRoute, ...MountedRoute[]],
    request: HttpRequest,
  ): Promise<HttpReply> {
    const started = performance.now();
    const [first] = versions;
    let mounted = first;
    let refused: BaseError | undefined;
    try {
      const version = mediaVersion.pick({
        method: first.route.method,
        path: first.fullPath,
        versions: versions.map((v) => v.route.version),
        accept: request.headers['accept'],
        contentType: request.headers['content-type'],
      });
      mounted = versions.find((v) => v.route.version === version) ?? first;
    } catch (e) {
      refused = BaseError.cast(e);
    }
    mounted.observe();
    let reply = await this._answer(mounted, paramsFor(mounted, first, request), refused);
    if (versions.length > 1) {
      // Caches keep an answer per version: the version comes from Accept.
      reply = {
        ...reply,
        headers: {
          ...reply.headers,
          Vary: varyHeader.merge(reply.headers['Vary'], 'Accept') ?? 'Accept',
        },
      };
    }
    const server = this._provider;
    const durationMs = performance.now() - started;
    httpServerMetrics.measured(request.method, mounted.fullPath, reply.status, durationMs / 1000);
    accessLog.write(request, mounted.fullPath, reply, durationMs);
    return server === undefined
      ? reply
      : await replyFinisher.finish(reply, request, server.finishSettings, durationMs);
  }

  /** The answer of the route's call; `refused` fails it before the input is read (a version). */
  private async _answer(
    mounted: MountedRoute,
    request: HttpRequest,
    refused?: BaseError,
  ): Promise<HttpReply> {
    const headers: Record<string, string> = {};
    let status: number | undefined;
    let contentType: string | undefined;
    const cookies = new Map<string, string>();
    const control: HttpResponseControl = {
      setStatus: (value) => {
        status = value;
      },
      setHeader: (name, value) => {
        headers[name] = value;
      },
      setContentType: (type) => {
        contentType = type;
      },
      setCookie: (name, value, options) => {
        cookies.set(name, stringifySetCookie({ ...options, name, value }));
      },
    };
    const correlationHeaders: Record<string, string> = {};
    // The call's context ends with `invoke`; the error answer is made in it (the filters read the
    // context, `Content-Language` the language the call's middleware set: `callLanguage`).
    const answerError = (thrown: unknown): HttpReply =>
      errorReply(thrown, { request, filters: mounted.filters });
    let inCall = answerError;
    // The locale a middleware set for the call (`callLanguage.set`), read once the call has run.
    let localeOf = (): string | undefined => undefined;
    // The writer runs in the call's context too: its helpers read the language and the fields.
    let write =
      mounted.writer === undefined ? undefined : mounted.writer.write.bind(mounted.writer);
    const read =
      this._provider?.queryMode === 'nested'
        ? { ...request, query: nestQuery(request.query) as unknown as HttpRequest['query'] }
        : request;
    const raw = mounted.route.inputClass === undefined ? read : inputOf(mounted, read);
    const result = await mounted.plan.invoke(raw, (ctx) => {
      inCall = asl.bind(answerError);
      localeOf = asl.bind(() =>
        callLanguage.given === undefined ? undefined : callLanguage.locale,
      );
      if (write !== undefined) {
        write = asl.bind(write);
      }
      const given = correlation.fromHeaders(request.headers);
      if (given !== undefined) {
        asl.setCorrelationId(given);
      }
      correlation.toHeaders(correlationHeaders);
      // The fields another service propagated (W3C baggage), through their rules, only from a
      // trusted caller (`isBaggageTrusted`); the caller's trace context is read either way.
      if (this._provider?.isBaggageTrusted === true) {
        propagation.fromHeaders(request.headers);
      } else {
        tracing.extract(request.headers);
      }
      httpCall.setAll({ method: request.method, route: mounted.fullPath, path: request.path });
      if (request.faas !== undefined) {
        faasCall.setAll(request.faas);
      }
      // The request and the answer stay in the handler context, never in the call scope.
      ctx.setLocal(HTTP_REQUEST, request);
      ctx.setLocal(CALL_REQUEST, request);
      ctx.setLocal(HTTP_RESPONSE, control);
      if (refused !== undefined) {
        throw refused;
      }
      checkMaintenance(mounted, headers);
      checkUploads(mounted.sources, request);
    });
    Object.assign(headers, correlationHeaders);
    const replyHeaders: Record<string, string | readonly string[]> =
      cookies.size === 0 ? headers : { ...headers, 'Set-Cookie': [...cookies.values()] };
    if (!result.ok) {
      const reply = inCall(result.error);
      return { ...reply, headers: withHeaders(replyHeaders, reply.headers) };
    }
    // A success answer says the locale of the call, unless the handler said another one; a cache
    // keeps an answer per language then (`Vary: Accept-Language`).
    const isLanguageSet = Object.keys(headers).some((n) => n.toLowerCase() === 'content-language');
    const locale = isLanguageSet ? undefined : localeOf();
    const answerHeaders =
      locale === undefined
        ? replyHeaders
        : varyHeader.add({ ...replyHeaders, 'Content-Language': locale }, 'Accept-Language');
    // A redirect (`@Redirect`, `httpRedirect.to`) never carries a body: no page, no JSON.
    if (status !== undefined && status >= 300 && status < 400 && 'Location' in headers) {
      return { status, headers: replyHeaders, body: undefined };
    }
    if (result.stream !== undefined && write !== undefined) {
      return {
        ...inCall(
          new DeveloperError('leyyo.http.writer-stream', {
            target: mounted.route.member,
            path: mounted.fullPath,
            hint: 'A route whose answer is written in another form (@Render) gets the whole body at once; a stream has none.',
            fix: 'Answer the items as a list, or leave the writer (@Render) out to stream them.',
          }),
        ),
        headers: replyHeaders,
      };
    }
    const eventStream = mounted.route.eventStream;
    if (eventStream !== undefined && result.stream === undefined) {
      return {
        ...inCall(
          new DeveloperError('leyyo.http.event-stream-not-iterable', {
            target: mounted.route.member,
            path: mounted.fullPath,
            hint: 'An @EventStream route answers server-sent events, one per item of an async iterable.',
            fix: 'Return an async iterable (an async * method), or leave @EventStream out to answer once.',
          }),
        ),
        headers: replyHeaders,
      };
    }
    if (result.stream !== undefined) {
      const encoded = encodeStream(
        result.stream,
        // An @EventStream route always answers SSE, whatever the client accepts.
        eventStream === undefined ? streamFormatOf(request.headers['accept'], contentType) : 'sse',
        eventStream,
      );
      const stream = {
        ...encoded,
        contentType: mediaVersion.of(encoded.contentType, mounted.route.version),
      };
      const streamHeaders =
        stream.format === 'sse' ? { 'Cache-Control': 'no-cache', ...answerHeaders } : answerHeaders;
      return { status: status ?? 200, headers: streamHeaders, body: undefined, stream };
    }
    if (write !== undefined) {
      if (contentType !== undefined) {
        return {
          ...inCall(
            new DeveloperError('leyyo.http.writer-content-type', {
              target: mounted.route.member,
              path: mounted.fullPath,
              contentType,
              hint: 'A route whose answer is written in another form (@Render) has the content type of that form; setContentType and @Download do not go with it.',
              fix: 'Leave setContentType and @Download out of the route, or leave @Render out.',
            }),
          ),
          headers: replyHeaders,
        };
      }
      let written: { readonly body: string | Uint8Array; readonly contentType: string };
      try {
        written = write(result.body);
      } catch (e) {
        const reply = inCall(e);
        return { ...reply, headers: withHeaders(replyHeaders, reply.headers) };
      }
      return {
        status: status ?? mounted.route.status ?? (mounted.route.method === 'POST' ? 201 : 200),
        headers: answerHeaders,
        body: written.body,
        contentType: written.contentType,
      };
    }
    // A list answers its `{ items, pagination }` envelope as it is; paging never goes to headers.
    const body = result.body;
    if (contentType !== undefined && typeof body !== 'string' && !(body instanceof Uint8Array)) {
      return {
        ...inCall(
          new DeveloperError('leyyo.http.text-body', {
            target: mounted.route.member,
            path: mounted.fullPath,
            hint: 'A handler that sets its own content type (setContentType, @Download) answers the bytes or the text of that type; an object has no form in it.',
            fix: 'Return a string or bytes (Uint8Array, Buffer), e.g. return Buffer.from(csv); or leave the content type out to answer JSON.',
          }),
        ),
        headers,
      };
    }
    const success =
      status ??
      mounted.route.status ??
      (body === undefined ? 204 : mounted.route.method === 'POST' ? 201 : 200);
    // A JSON answer names the version of its route (from 2); a handler's own type stays as it is.
    return contentType === undefined
      ? { status: success, headers: answerHeaders, body, version: mounted.route.version }
      : { status: success, headers: answerHeaders, body, contentType };
  }
}

/**
 * The handler's headers with those of its error answer over them; `Vary` keeps the names of both.
 */
function withHeaders(
  own: Readonly<Record<string, string | readonly string[]>>,
  answer: Readonly<Record<string, string | readonly string[]>>,
): Record<string, string | readonly string[]> {
  const isVary = (name: string): boolean => name.toLowerCase() === 'vary';
  const entries = Object.entries(answer);
  const rest = Object.fromEntries(entries.filter(([name]) => !isVary(name)));
  const names = entries.filter(([name]) => isVary(name)).flatMap(([, value]) => [value].flat());
  // `add` without names only joins the handler's own `Vary` under one name.
  return varyHeader.add({ ...varyHeader.add(own), ...rest }, ...names);
}

/**
 * The request with the path parameters named as `mounted` names them: the provider route of a
 * method and path is the first version's, and another version may name its parameters otherwise
 * (`/orders/:id`, `/orders/:orderId`); they are matched by position.
 */
function paramsFor(mounted: MountedRoute, first: MountedRoute, request: HttpRequest): HttpRequest {
  if (mounted === first || mounted.fullPath === first.fullPath) {
    return request;
  }
  const params = Object.fromEntries(
    first.route.params.flatMap((name, index) => {
      const own = mounted.route.params[index];
      const value = request.params[name];
      return own === undefined || value === undefined ? [] : [[own, value]];
    }),
  );
  return { ...request, params };
}

/**
 * The raw input of the handler: the default source's object (the query or the JSON body, so
 * unknown fields reach `extra: 'reject'`), each field then taken from its own source.
 */
function inputOf(mounted: MountedRoute, request: HttpRequest): Record<string, unknown> {
  const defaults = mounted.defaultSource === 'body' ? request.body : request.query;
  // A field of another source never takes a value from the default source's object.
  const elsewhere = new Set(
    mounted.sources.filter((s) => s.source !== mounted.defaultSource).map((s) => s.field),
  );
  const raw: Record<string, unknown> = Object.fromEntries(
    Object.entries(isRecord(defaults) ? defaults : {}).filter(([key]) => !elsewhere.has(key)),
  );
  for (const source of mounted.sources) {
    if (source.source === mounted.defaultSource) {
      continue;
    }
    const value = valueOf(source, request);
    if (value !== undefined) {
      raw[source.field] = value;
    }
  }
  return raw;
}

function valueOf(source: FieldSource, request: HttpRequest): unknown {
  switch (source.source) {
    case 'path':
      return request.params[source.key];
    case 'query':
      return request.query[source.key];
    case 'header':
      return request.headers[source.key];
    case 'cookie':
      return cookiesOf(request)[source.key];
    case 'body':
      return isRecord(request.body) ? request.body[source.key] : undefined;
    case 'upload': {
      const files = request.files[source.key] ?? [];
      return files.length <= 1 ? files[0] : files;
    }
  }
}

const parsedCookies = new WeakMap<HttpRequest, Cookies>();

/** The cookies of the `Cookie` header, parsed once per request. */
function cookiesOf(request: HttpRequest): Cookies {
  let cookies = parsedCookies.get(request);
  if (cookies === undefined) {
    cookies = parseCookie(request.headers['cookie'] ?? '');
    parsedCookies.set(request, cookies);
  }
  return cookies;
}

/**
 * Fails a route that the central application turned off (`httpMaintenance`): 503 with the reason
 * and the end time, and `Retry-After` in seconds when the end is known.
 * @throws {RouteMaintenanceError}
 */
function checkMaintenance(mounted: MountedRoute, headers: Record<string, string>): void {
  const held = httpMaintenance.find({
    method: mounted.route.method,
    path: mounted.fullPath,
    owner: mounted.owner,
  });
  if (held === undefined) {
    return;
  }
  if (held.until !== undefined) {
    headers['Retry-After'] = String(
      Math.max(0, Math.ceil((Date.parse(held.until) - Date.now()) / 1000)),
    );
  }
  throw new RouteMaintenanceError({
    ...(held.reason === undefined ? {} : { reason: held.reason }),
    ...(held.until === undefined ? {} : { until: held.until }),
  });
}

/** The size and media type limits of the upload fields. */
function checkUploads(sources: readonly FieldSource[], request: HttpRequest): void {
  for (const source of sources) {
    if (source.source !== 'upload') {
      continue;
    }
    for (const file of request.files[source.key] ?? ([] as readonly HttpFile[])) {
      if (source.maxSizeBytes !== undefined && file.size > source.maxSizeBytes) {
        throw new UploadTooLargeError({ field: source.field, maxSizeBytes: source.maxSizeBytes });
      }
      if (source.types !== undefined && !source.types.includes(file.type)) {
        throw new UploadTypeError({ field: source.field, types: source.types.join(', ') });
      }
    }
  }
}

/** The HTTP side of the process. */
export const httpServer = new HttpServer();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.http-server.server', async () => {
  await httpServer.close();
  httpServer.$testReset();
});

/**
 * Puts the HTTP server into the lifecycle: routes are mounted and the server listens when the
 * application gets ready; it closes when the application drains.
 */
@Injectable()
export class HttpServerHost {
  /** Mounts the routes and starts the HTTP server. */
  @OnReady()
  async start(): Promise<void> {
    httpServer.mount();
    await httpServer.listen();
  }

  /** Closes the HTTP server. */
  @OnDrain()
  async stop(): Promise<void> {
    await httpServer.close();
  }
}
