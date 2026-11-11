import {
  type AnyClass,
  asl,
  builtin,
  compileHandler,
  type CompileOptions,
  correlation,
  defineHost,
  DeveloperError,
  getFqn,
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
} from '@leyyo/core';
import { parseCookie, stringifySetCookie, type Cookies, type SetCookie } from 'cookie';
import {
  joinPath,
  routesOf,
  sourcesOf,
  type FieldSource,
  type HttpFile,
  type HttpMethod,
  type HttpRoute,
  type HttpSource,
} from '@leyyo/common-http';
import { httpErrorFilters, type HttpErrorFilter } from './error-filters.ts';
import { errorReply, RouteNotFoundError, UploadTooLargeError, UploadTypeError } from './errors.ts';
import { faasCall } from './faas-call.ctx.ts';
import { httpCall } from './http-call.ctx.ts';
import type { FunctionRequest } from './function.ts';
import {
  HttpServerProvider,
  type HttpProviderRoute,
  type HttpReply,
  type HttpRequest,
} from './provider.ts';
import { nestQuery } from './nested-query.ts';
import { replyFinisher } from './reply-finish.ts';
import { HttpRouter } from './router.ts';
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

/** Leyyo's own prefix below the context path: every endpoint Leyyo defines is under it. */
const RESERVED_PREFIX = '/leyyo';

/**
 * Whether a path below the context path is Leyyo's: `/leyyo` itself or under `/leyyo/`, in any
 * case (some frameworks route without it). `/leyyoish` and `/api/leyyo` are not.
 */
function isReserved(path: string): boolean {
  const lower = path.toLowerCase();
  return lower === RESERVED_PREFIX || lower.startsWith(`${RESERVED_PREFIX}/`);
}

/**
 * Refuses a route of the application under Leyyo's prefix (`isReserved`), so it never collides
 * with an endpoint Leyyo defines (`/leyyo/scheduler/...`, `/leyyo/hooks/...`).
 * @param below - The route's path below the context path.
 * @param route - The method and the full path, for the error.
 * @param route.method - The HTTP method.
 * @param route.path - The full path, context path included.
 * @param target - The controller's member or the API that added the route, for the error.
 * @param owner - The controller class; a route of a class whose FQN starts with `leyyo.` is
 * Leyyo's own. A route without a class (`addRoute`) is never Leyyo's.
 * @throws {DeveloperError} `leyyo.http.reserved-path`.
 */
function checkReserved(
  below: string,
  route: { readonly method: HttpMethod; readonly path: string },
  target: string,
  owner?: AnyClass,
): void {
  // The FQN is read only for a reserved path: reading a missing one fixes it as missing.
  if (!isReserved(below) || (owner !== undefined && getFqn(owner)?.startsWith('leyyo.') === true)) {
    return;
  }
  throw setupError(
    'leyyo.http.reserved-path',
    `${route.method} ${route.path} of ${target} is under ${RESERVED_PREFIX}/, which is reserved for the endpoints of Leyyo; move the route`,
    {
      path: route.path,
      method: route.method,
      target,
      hint: `Paths under ${RESERVED_PREFIX}/ belong to the endpoints of Leyyo (health, metrics, ...); a route of the application there could hide one of them.`,
      fix: `Move the route out of ${RESERVED_PREFIX}/, e.g. @Get('/admin/metrics') instead of @Get('${RESERVED_PREFIX}/metrics').`,
    },
  );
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
  /** The error filters of the route, then of its controller (`@ErrorFilter`). */
  readonly filters: readonly HttpErrorFilter[];
}

/**
 * The HTTP side of the application: at startup it finds the controllers, compiles their routes
 * once and hands them to the HTTP server provider; for each request it builds the handler's
 * input from the request's parts and turns the result into an answer.
 */
export class HttpServer {
  private _provider: HttpServerProvider | undefined;
  private _mounted: MountedRoute[] = [];
  private _router = new HttpRouter();
  /** Routes added with `addRoute`, by their shape (`POST /orders-api/graphql`). */
  private _added = new Map<string, HttpProviderRoute>();

  /** The routes mounted so far, with their full paths: the controllers', then the added ones. */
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
    const own = server.contextPath;
    const path = joinPath(route.path);
    const below =
      own !== '' && (path === own || path.startsWith(`${own}/`))
        ? path.slice(own.length) || '/'
        : path;
    checkReserved(below, route, 'httpServer.addRoute');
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
    this._added.set(shape, route);
    this._router.add(route);
    server.addRoute(route);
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
        checkReserved(route.path, { method: route.method, path: fullPath }, where, cls);
        const other = known.get(shape);
        if (other !== undefined) {
          throw setupError(
            'leyyo.http.duplicate-route',
            `${route.method} ${fullPath} is served by both ${other} and ${where}`,
            {
              route: `${route.method} ${fullPath}`,
              targets: [other, where],
              hint: 'A method and a path find one handler; two handlers of the same route would leave it unclear which one answers.',
              fix: `Give one of ${other} and ${where} another path or method, or remove one of them.`,
            },
          );
        }
        known.set(shape, where);
        const mounted = this._mountRoute(route, fullPath, cls, options, where);
        this._mounted.push(mounted);
        const providerRoute: HttpProviderRoute = {
          method: route.method,
          path: fullPath,
          handle: (request) => this._handle(mounted, request),
        };
        this._router.add(providerRoute);
        server.addRoute(providerRoute);
      }
    }
    this._provider = server;
    return server;
  }

  /** Starts the HTTP server provider (after `mount`). */
  async listen(): Promise<void> {
    const server = this._provider;
    if (server === undefined) {
      return;
    }
    const address = await server.listen();
    logger.named('leyyo.http.HttpServer').info('http server listening', {
      provider: server.label,
      port: address.port,
      routes: this._mounted.length,
    });
  }

  /**
   * Answers a request through the mounted routes without a network, with the same input
   * pipeline, policies and answers as a request the provider takes; 404 when no route matches.
   * The path is full, context path included. Used to run requests inside a request (bulk).
   */
  dispatch(request: FunctionRequest): Promise<HttpReply> {
    const found = this._router.match(request.method, request.path);
    if (found === undefined) {
      return Promise.resolve(
        errorReply(new RouteNotFoundError({ method: request.method, path: request.path })),
      );
    }
    return found.route
      .handle({ ...request, method: found.route.method, params: found.params })
      .then(bufferReply);
  }

  /** Stops taking requests and waits for the running ones. */
  async close(): Promise<void> {
    await this._provider?.close();
  }

  /** Forgets the mounted routes. Only for tests. */
  $testReset(): void {
    this._provider = undefined;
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
  ): MountedRoute {
    const defaultSource: HttpSource = QUERY_METHODS.includes(route.method) ? 'query' : 'body';
    const sources =
      route.inputClass === undefined ? [] : this._sourcesOf(route, route.inputClass, where);
    return {
      route,
      fullPath,
      sources,
      defaultSource,
      plan: compileHandler(cls, route.member, options),
      filters: httpErrorFilters.ofRoute(cls, route.member),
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

  private async _handle(mounted: MountedRoute, request: HttpRequest): Promise<HttpReply> {
    const started = performance.now();
    const reply = await this._answer(mounted, request);
    const server = this._provider;
    return server === undefined
      ? reply
      : replyFinisher.finish(reply, request, server.finishSettings, performance.now() - started);
  }

  private async _answer(mounted: MountedRoute, request: HttpRequest): Promise<HttpReply> {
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
    const read =
      this._provider?.queryMode === 'nested'
        ? { ...request, query: nestQuery(request.query) as unknown as HttpRequest['query'] }
        : request;
    const raw = mounted.route.inputClass === undefined ? read : inputOf(mounted, read);
    const result = await mounted.plan.invoke(raw, (ctx) => {
      inCall = asl.bind(answerError);
      const given = correlation.fromHeaders(request.headers);
      if (given !== undefined) {
        asl.setCorrelationId(given);
      }
      correlation.toHeaders(correlationHeaders);
      // The fields another service propagated (W3C baggage), through their rules.
      propagation.fromHeaders(request.headers);
      httpCall.setAll({ method: request.method, route: mounted.fullPath, path: request.path });
      if (request.faas !== undefined) {
        faasCall.setAll(request.faas);
      }
      // The request and the answer stay in the handler context, never in the call scope.
      ctx.setLocal(HTTP_REQUEST, request);
      ctx.setLocal(HTTP_RESPONSE, control);
      checkUploads(mounted.sources, request);
    });
    Object.assign(headers, correlationHeaders);
    const replyHeaders: Record<string, string | readonly string[]> =
      cookies.size === 0 ? headers : { ...headers, 'Set-Cookie': [...cookies.values()] };
    if (!result.ok) {
      const reply = inCall(result.error);
      return { ...reply, headers: { ...replyHeaders, ...reply.headers } };
    }
    if (result.stream !== undefined) {
      const stream = encodeStream(
        result.stream,
        streamFormatOf(request.headers['accept'], contentType),
      );
      const streamHeaders =
        stream.format === 'sse' ? { 'Cache-Control': 'no-cache', ...replyHeaders } : replyHeaders;
      return { status: status ?? 200, headers: streamHeaders, body: undefined, stream };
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
    return contentType === undefined
      ? { status: success, headers: replyHeaders, body }
      : { status: success, headers: replyHeaders, body, contentType };
  }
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
