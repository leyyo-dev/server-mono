import {
  asl,
  builtin,
  classNode,
  compileHandler,
  defineHost,
  fieldsOf,
  Injectable,
  logger,
  OnDrain,
  OnReady,
  provider,
  registry,
  setupError,
  token,
  type AnyClass,
  type CompileOptions,
  type TypeNode,
} from '@leyyo/core';
import type { HttpFile } from '../contract/file.ts';
import { HttpList } from '../contract/list.ts';
import { joinPath, routesOf, type HttpMethod, type HttpRoute } from '../contract/route.ts';
import { declaredSourcesOf, type FieldSource, type HttpSource } from '../contract/source.ts';
import { UploadTooLargeError, UploadTypeError } from './errors.ts';
import { HttpServerProvider, type HttpReply, type HttpRequest } from './provider.ts';

/** Sets the status and headers of the answer from a handler or a middleware. */
export interface HttpResponseControl {
  /** The status of a successful answer; errors keep their own. */
  setStatus(status: number): void;
  /** A response header, e.g. `setHeader('Cache-Control', 'no-store')`. */
  setHeader(name: string, value: string): void;
}

/** The request of the running HTTP call, for middleware (e.g. the `Authorization` header). */
export const HTTP_REQUEST = token<HttpRequest>('leyyo.http.Request');
/** The status and headers of the running HTTP call's answer. */
export const HTTP_RESPONSE = token<HttpResponseControl>('leyyo.http.Response');

/** Options of `@Controller`. */
export interface ControllerOptions {
  /** The base path when the class has no `@HttpApi` (a controller without a contract). */
  readonly path?: string;
}

const controllerDef = builtin('leyyo.http.Controller', () =>
  defineHost<ControllerOptions | undefined>({ fqn: 'leyyo.http.Controller', context: 'http' }),
);

/**
 * A class that serves HTTP routes: it extends its contract (`@HttpApi`) or gives its own base
 * path, `@Controller({ path: '/orders' })`. Controllers are injectable.
 */
export const Controller = controllerDef.factory((options?: ControllerOptions) =>
  controllerDef.decorate(options),
);

const CORRELATION_ID = /^[\w.:-]{1,128}$/;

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
  readonly isList: boolean;
  readonly plan: ReturnType<typeof compileHandler>;
}

/**
 * The HTTP side of the application: at startup it finds the controllers, compiles their routes
 * once and hands them to the HTTP server provider; for each request it builds the handler's
 * input from the request's parts and turns the result into an answer.
 */
export class HttpServer {
  #provider: HttpServerProvider | undefined;
  #mounted: MountedRoute[] = [];

  /** The routes mounted so far, with their full paths. */
  get routes(): readonly { readonly method: HttpMethod; readonly path: string }[] {
    return this.#mounted.map((m) => ({ method: m.route.method, path: m.fullPath }));
  }

  /**
   * Compiles the routes of every controller (or of `controllers`) and registers them with the
   * attached HTTP server provider. The lifecycle does it when the application gets ready.
   * @throws {DeveloperError} `leyyo.http.no-server`, `leyyo.http.duplicate-route`,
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
          { controllers: controllers.map((c) => c.name) },
        );
      }
      return undefined;
    }
    const known = new Map<string, string>();
    for (const cls of controllers) {
      const [host] = registry.decoratorsOf(cls, { def: controllerDef });
      const basePath = (host?.options as ControllerOptions | undefined)?.path ?? '';
      for (const route of routesOf(cls, basePath)) {
        const fullPath = joinPath(server.contextPath, route.path);
        const shape = `${route.method} ${fullPath.replaceAll(/:[^/]+/g, ':')}`;
        const where = `${cls.name}.${route.member}`;
        const other = known.get(shape);
        if (other !== undefined) {
          throw setupError(
            'leyyo.http.duplicate-route',
            `${route.method} ${fullPath} is served by both ${other} and ${where}`,
            { route: `${route.method} ${fullPath}`, targets: [other, where] },
          );
        }
        known.set(shape, where);
        const mounted = this.#mountRoute(route, fullPath, cls, options, where);
        this.#mounted.push(mounted);
        server.addRoute({
          method: route.method,
          path: fullPath,
          handle: (request) => this.#handle(mounted, request),
        });
      }
    }
    this.#provider = server;
    return server;
  }

  /** Starts the HTTP server provider (after `mount`). */
  async listen(): Promise<void> {
    const server = this.#provider;
    if (server === undefined) {
      return;
    }
    const address = await server.listen();
    logger.named('leyyo.http.HttpServer').info('http server listening', {
      provider: server.label,
      port: address.port,
      routes: this.#mounted.length,
    });
  }

  /** Stops taking requests and waits for the running ones. */
  async close(): Promise<void> {
    await this.#provider?.close();
  }

  /** Forgets the mounted routes. Only for tests. */
  $testReset(): void {
    this.#provider = undefined;
    this.#mounted = [];
  }

  #mountRoute(
    route: HttpRoute,
    fullPath: string,
    cls: AnyClass,
    options: CompileOptions,
    where: string,
  ): MountedRoute {
    const defaultSource: HttpSource = QUERY_METHODS.includes(route.method) ? 'query' : 'body';
    const sources =
      route.inputClass === undefined ? [] : this.#sourcesOf(route, route.inputClass, where);
    return {
      route,
      fullPath,
      sources,
      defaultSource,
      isList: isListType(route.output),
      plan: compileHandler(cls, route.member, options),
    };
  }

  /** The source of every field of the input: declared, a path parameter, or the method's default. */
  #sourcesOf(route: HttpRoute, cls: AnyClass, where: string): FieldSource[] {
    const declared = declaredSourcesOf(cls);
    const defaultSource: HttpSource = QUERY_METHODS.includes(route.method) ? 'query' : 'body';
    for (const source of declared.values()) {
      if (source.source === 'path' && !route.params.includes(source.field)) {
        throw setupError(
          'leyyo.http.unknown-path-param',
          `${cls.name}.${source.field} is a path parameter, but ${route.path} has no :${source.field}: ${where}`,
          { field: source.field, path: route.path, target: where },
        );
      }
    }
    return fieldsOf(cls).map(
      (field) =>
        declared.get(field.name) ?? {
          field: field.name,
          key: field.name,
          source: route.params.includes(field.name) ? 'path' : defaultSource,
          isExplicit: false,
        },
    );
  }

  async #handle(mounted: MountedRoute, request: HttpRequest): Promise<HttpReply> {
    const headers: Record<string, string> = {};
    let status: number | undefined;
    const control: HttpResponseControl = {
      setStatus: (value) => {
        status = value;
      },
      setHeader: (name, value) => {
        headers[name] = value;
      },
    };
    let correlationId: string | undefined;
    const raw = mounted.route.inputClass === undefined ? request : inputOf(mounted, request);
    const result = await mounted.plan.invoke(raw, (ctx) => {
      const given = request.headers['correlation-id'];
      if (given !== undefined && CORRELATION_ID.test(given)) {
        asl.setCorrelationId(given);
      }
      correlationId = asl.correlationId;
      ctx.set(HTTP_REQUEST, request);
      ctx.set(HTTP_RESPONSE, control);
      checkUploads(mounted.sources, request);
    });
    if (correlationId !== undefined) {
      headers['Correlation-Id'] = correlationId;
    }
    if (!result.ok) {
      return { status: result.status, headers, body: result.body };
    }
    let body = result.body;
    if (mounted.isList && isRecord(body)) {
      headers['Total-Count'] = String(body['total']);
      headers['Result-Offset'] = String(body['offset']);
      body = body['items'];
    }
    const success =
      status ??
      mounted.route.status ??
      (body === undefined ? 204 : mounted.route.method === 'POST' ? 201 : 200);
    return { status: success, headers, body };
  }
}

/** Whether an output type is `HttpList<T>`, sent as an array with paging headers. */
function isListType(node: TypeNode | undefined): boolean {
  return node?.kind === 'ref' && node.name === classNode(HttpList).name && node.args.length === 1;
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
    case 'body':
      return isRecord(request.body) ? request.body[source.key] : undefined;
    case 'upload': {
      const files = request.files[source.key] ?? [];
      return files.length <= 1 ? files[0] : files;
    }
  }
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
