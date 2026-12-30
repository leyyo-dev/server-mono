import { streamBodyReader } from './stream-body.ts';
import { routeBodyLimit } from './route-body-limit.ts';
import {
  container as globalContainer,
  containerOf,
  type AnyClass,
  asl,
  BaseError,
  builtin,
  CALL_REQUEST,
  callDeadline,
  callHandler,
  callEndpointTool,
  callLanguage,
  type CallEndpointInput,
  compileHandler,
  type CompileOptions,
  closing,
  correlation,
  defineHost,
  deployment,
  DeveloperError,
  type Environment,
  getFqn,
  headerAliases,
  type HookCall,
  Injectable,
  isolated,
  Isolated,
  type IsolatedTarget,
  inputWriteMarks,
  jsonInput,
  lazyHost,
  lazyRecords,
  type LazyHost,
  type LazyRecord,
  logger,
  MiddlewareDef,
  OnDrain,
  OnReady,
  OnServe,
  OnShutdown,
  pipeline,
  propagation,
  provider,
  registry,
  ServiceUnavailableError,
  setupError,
  stereotypes,
  testResets,
  timeLimits,
  type WarningTarget,
  config,
  CommonConfig,
  InputConfig,
  appGraph,
  ValidationError,
  type HandlerContext,
} from '@leyyo/core';
import { ServerConfig } from '../config/server.config.ts';
import { parseCookie, stringifySetCookie, type Cookies } from 'cookie';
import {
  httpPrefer,
  httpMediaType,
  inputShapes,
  joinPath,
  mediaVersion,
  routesOf,
  type FieldSource,
  type HttpFile,
  type HttpMethod,
  type HttpRoute,
  type HttpSource,
  type InputShape,
  HTTP_REQUEST,
  HTTP_RESPONSE,
  type CookieOptions,
  type HttpResponseControl,
  viaHeader,
  routePath,
} from '@leyyo/common-http';
import { answerLinks } from './answer-links.ts';
import { httpServerAttachWatch } from './attach-watch.ts';
import { linkHeader } from './link-header.ts';
import { listLinks } from './list-links.ts';
import { httpBodyWriters, type HttpBodyWriter } from './body-writer.ts';
import { httpErrorFilters, type HttpErrorFilter } from './error-filters.ts';
import { errorReply } from './errors.ts';
import { RouteNotFoundError } from './errors/route-not-found.error.ts';
import { UploadTooLargeError } from './errors/upload-too-large.error.ts';
import { UploadCountError } from './errors/upload-count.error.ts';
import { UploadTypeError } from './errors/upload-type.error.ts';
import { faasCall } from './faas-call.ctx.ts';
import { httpCall } from './http-call.ctx.ts';
import type { FunctionRequest } from './function.ts';
import {
  HttpServerProvider,
  type HttpCloseOptions,
  type HttpProviderRoute,
  type HttpQueryMode,
  type HttpReply,
  type HttpRequest,
} from './provider.ts';
import { accessLog } from './access-log.ts';
import { httpMaintenance } from './maintenance.ts';
import { RouteMaintenanceError } from './errors/route-maintenance.error.ts';
import { httpServerMetrics } from './metrics.ts';
import { nestQuery, preloadNestQuery } from './nested-query.ts';
import { preloadMultipart, type UploadField } from './body.ts';
import { replyFinisher } from './reply-finish.ts';
import { reservedPath } from './reserved-path.ts';
import { isolatedCaller, type RecordedSecurity } from './isolated-caller.ts';
import { signedLinks } from './signed-links.ts';
import { routeChecks, type ConflictingRoute, type ReportPlace } from './route-checks.ts';
import { uploadContent } from './upload-content.ts';
import { routeDeprecation } from './route-deprecation.ts';
import { varyHeader } from './vary.ts';
import { uploadFiles, type UploadStorageMode } from './upload-files.ts';
import { loopWatch } from './loop-watch.ts';
import { HttpRouter, routeParamNamesOf, routeShapeOf, type RouteMatch } from './router.ts';
import {
  bufferReply,
  type BufferLimits,
  byteStream,
  encodeStream,
  isItemStreamType,
  streamFormatOf,
} from './stream.ts';
import { FQN } from '../leyyo/namespace.ts';

const log = logger.named(FQN.of('HttpServer'));

/** The environments of a developer machine and of tests, where the routes are not warmed up. */
const LOCAL_ENVIRONMENTS: readonly Environment[] = ['development', 'test'];

/**
 * The request of the running HTTP call, for middleware (e.g. the `Authorization` header), and the
 * status and headers of its answer; both live in leyyo/common-mono's `@leyyo/common-http` and are
 * re-exported here, one token each whichever package a reader imports them from.
 */
export { HTTP_REQUEST, HTTP_RESPONSE, type CookieOptions, type HttpResponseControl };

/** Options of `@Controller`. */
export interface ControllerOptions {
  /**
   * The base path when the class has no `@HttpApi` (a controller without a contract); a function
   * is read when the routes are mounted, after the config is loaded, so the path can come from it:
   * `path: () => config.get(InfraConfig).healthPath`.
   */
  readonly path?: string | (() => string);
  /**
   * Whether the controller's routes match their fixed parts in any case, to imitate a legacy API
   * (`/api/Users` and `/api/users` alike); path parameters keep their case. Unset: the server's
   * `isCaseInsensitive` (`.http(...)`), off by default.
   */
  readonly isCaseInsensitive?: boolean;
  /**
   * Whether the controller's routes are internal (the probes and metrics of `@leyyo/app-infra`):
   * on a server with an internal port (`SERVER_INTERNAL_PORT`, `.http({ internalPort })`) they are
   * served only there, so a Service that opens the main port alone never lets them out of the
   * pod; without one they are served on the main port like any other. Off by default (app-2).
   */
  readonly isInternal?: boolean;
  /**
   * The controller decides itself who may call its routes, without a security decorator of
   * `@leyyo/security`: it checks the caller in its own code, or its routes are open by their
   * nature (a health probe). Its routes are then not told of nor closed as unsecured
   * (`leyyo.server.route.unsecured`), whatever file or bundle the class is in. For the ready-made
   * controllers of a package that cannot depend on `@leyyo/security`; a controller of an
   * application says `@Public()` instead. It opens nothing: the app-wide security still applies.
   */
  readonly hasOwnSecurity?: boolean;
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

const controllerDef = builtin(FQN.of('Controller'), () =>
  defineHost<ControllerOptions | undefined>({
    fqn: FQN.of('Controller'),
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

/** The headers of a route's deprecation, or `undefined` when there are none. */
function deprecationOf(
  headers: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> | undefined {
  return Object.keys(headers).length === 0 ? undefined : headers;
}

/** The shape of a route, its path parameters unnamed: `GET /orders/:` for `/orders/:orderId`. */
function shapeOf(method: HttpMethod, path: string): string {
  return `${method} ${routeShapeOf(path)}`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whether a body is an object of fields: a record, never bytes (`Uint8Array`). */
const isObjectBody = (value: unknown): value is Record<string, unknown> =>
  isRecord(value) && !ArrayBuffer.isView(value);

/** How the raw input of a route's handler is read from a request, for one input type. */
interface InputReading {
  readonly route: HttpRoute;
  readonly sources: readonly FieldSource[];
  /** How the handler's raw input is built (`inputShapes`). */
  readonly inputKind: InputShape['kind'];
  readonly defaultSource: HttpSource;
  /**
   * The fields taken from another source than the default one, which never take a value from the
   * default source's object; worked out once, at the mount (`elsewhereOf`, server-532).
   */
  readonly elsewhere: ReadonlySet<string>;
}

/** A route ready to answer, with what was worked out at startup. */
interface MountedRoute extends InputReading {
  readonly fullPath: string;
  /**
   * How the input is read for a body in a media type with an input type of its own (`@InputFor`,
   * common-1987), by media type; empty for a route without one.
   */
  readonly inputsFor: ReadonlyMap<string, InputReading>;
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
  /**
   * Set when the route cannot work (`routeChecks`): every call is answered with this developer
   * error (500), the handler never runs.
   */
  readonly closed: DeveloperError | undefined;
  /** Where the files of its forms are kept (`@UploadStorage`, else the server's). */
  readonly uploadStorage: UploadStorageMode;
  /**
   * The headers of its deprecation, sent with every answer, errors included
   * (`routeDeprecation.headersOf`); `undefined` when it is not deprecated or has no days, so an
   * answer asks no `Object.keys` (common-1892).
   */
  readonly deprecation: Readonly<Record<string, string>> | undefined;
  /** `METHOD /full/path`, the name of the route in the watch of the event loop (`loopWatch`). */
  readonly label: string;
}

/**
 * A version of a route as the route of the provider serves it: of a controller loaded at start,
 * mounted then, or of the record of a lazy controller (`@Lazy() @Controller`), whose class its
 * first call loads.
 */
interface RouteVersion {
  readonly method: HttpMethod;
  /** The full path, context path included. */
  readonly fullPath: string;
  readonly member: string;
  readonly version: number;
  /** Names of the path parameters, in order. */
  readonly params: readonly string[];
  /** Where the files of its forms are kept, as the provider was told at start. */
  readonly uploadStorage: UploadStorageMode;
  /** `@StreamBody` stands on it: its body comes as a stream (`HttpRequest.bodyStream`). */
  readonly isBodyStreamed?: boolean;
  /**
   * The body limit of its record (`@BodyLimit`, server-633), for a version of a lazy controller:
   * it holds until the class is loaded, then the class's (`MountedRoute.route`) does; an isolated
   * controller is never loaded here, so its record's holds always. Unset: none was recorded.
   */
  readonly bodyLimitBytes?: number;
  /** Marks the route used: the first call reports it observed on the hub (`callEndpointTool`). */
  readonly observe: () => void;
  /** The FQN of its lazy controller; `undefined` for a controller loaded at start. */
  readonly fqn: string | undefined;
  /**
   * The class of an isolated controller (`@Lazy() @Isolated()`): every call runs in a worker of its
   * own, which loads the class; this process never does.
   */
  readonly isolated?: IsolatedTarget & {
    /** The key of the route in its class (`routeKeyOf`), which the worker mounts. */
    readonly key: string;
    /** How the main thread authenticates the route before its worker starts. */
    readonly security?: RecordedSecurity;
  };
  /** The route ready to answer; `undefined` while its lazy controller is not loaded. */
  readonly mounted: MountedRoute | undefined;
  /**
   * The route ready to answer, its lazy controller loaded first: once, shared by concurrent first
   * calls; after a failed load the next call loads again.
   * @throws {DeveloperError} `leyyo.http.lazy-load-failed`, `leyyo.http.lazy-not-a-controller`,
   * `leyyo.http.lazy-route-missing`, and the errors of `compileHandler`.
   */
  load(): Promise<MountedRoute>;
}

/** A route of the record of a lazy controller, as `leyyo extract` writes it. */
interface RecordedRoute {
  readonly member: string;
  readonly method: HttpMethod;
  /** The path below the context path: the base path of the class and the route's. */
  readonly path: string;
  /** `@Version`; 1 without it. */
  readonly version: number;
  /** `@EventStream` stands on the route. */
  readonly isEventStream?: true;
  /** `@UploadStorage` of the route, else of its controller. */
  readonly uploadStorage?: UploadStorageMode;
  /**
   * `@BodyLimit` of the route, else of its controller (server-633): the largest body it reads, in
   * bytes, before its class is loaded. Left out without one; a record without it (written before
   * leyyo/cli-mono wrote it) reads within the server's limits until the class loads.
   */
  readonly bodyLimitBytes?: number;
  /**
   * A route of an isolated controller: how the main thread authenticates it before its worker
   * starts (`RecordedSecurity`); left out when nothing of it stands on the route or its class.
   */
  readonly security?: RecordedSecurity;
}

/**
 * The `data` of the record of a controller (`lazyRecords.of('controller')`): the argument of its
 * `@Controller` and its routes, sorted by `routeKeyOf`. `leyyo extract` writes it from the source; the
 * server builds the same from a loaded class for `lazyRecords.verify`.
 */
interface ControllerRecordData {
  readonly options: ControllerOptions;
  readonly routes: readonly RecordedRoute[];
}

/** The place of a route of a lazy controller, worked out at start from its record. */
interface RecordedSlot {
  readonly fullPath: string;
  readonly observe: () => void;
  readonly uploadStorage: UploadStorageMode;
}

/** A lazy controller once loaded: its routes ready to answer, by `routeKeyOf`. */
type LoadedController = ReadonlyMap<string, MountedRoute>;

/** The settings of the server an answer reads; the attached provider's, or those of the caller. */
interface AnswerSettings {
  readonly queryMode: HttpQueryMode | undefined;
  readonly isBaggageTrusted: boolean | undefined;
  readonly isPrecognitive: boolean | undefined;
}

/**
 * A call of a route of an isolated controller as it crosses into its worker: the request without
 * its signal and files, the route's full path, the settings of the server and the middleware of the
 * application (`pipeline.use`), which the worker adds again by FQN.
 */
interface IsolatedRouteCall {
  readonly request: Omit<HttpRequest, 'signal' | 'files'>;
  readonly fullPath: string;
  readonly settings: AnswerSettings;
  readonly middleware: readonly { readonly fqn: string; readonly options: unknown }[];
  /** The FQNs of middleware of the application whose options cannot cross into a worker. */
  readonly uncloned: readonly string[];
}

/** The name of the invoker that answers a route of an isolated controller in its worker. */
const ROUTE_INVOKER = 'leyyo.http.route';

/** The key of a route of a controller: its member, method, path and version. */
function routeKeyOf(route: {
  readonly member: string;
  readonly method: string;
  readonly path: string;
  readonly version: number;
}): string {
  return `${route.member}\u0000${route.method}\u0000${route.path}\u0000${String(route.version)}`;
}

/** The names of the path parameters of a path, in order: `/orders/:orderId` → `['orderId']`. */
function paramsOfPath(path: string): string[] {
  return routeParamNamesOf(path);
}

/** Methods whose requests carry no body, so no form with files. */
const BODYLESS_METHODS: readonly string[] = ['GET', 'HEAD', 'DELETE'];

/**
 * Whether a version takes the files of a form: its input has an upload field. Until its lazy
 * controller is loaded only its record is known, so a route of a method with a body may.
 */
function acceptsUploadsOf(version: RouteVersion): boolean {
  if (version.isolated !== undefined) {
    // The files of a form cannot cross into a worker.
    return false;
  }
  return version.mounted === undefined
    ? !BODYLESS_METHODS.includes(version.method)
    : version.mounted.sources.some((f) => f.source === 'upload');
}
/**
 * The body limit of a route's versions (`@BodyLimit`, server-395): the largest among the versions
 * that have one, since the body is read before its version is picked; `undefined` when none has
 * one, so the server's limits hold. A version of a lazy controller not loaded yet, and one of an
 * isolated controller, takes the limit of its record (server-633); once loaded, its class's.
 */
function bodyLimitOf(versions: readonly RouteVersion[]): number | undefined {
  let largest: number | undefined;
  for (const version of versions) {
    const own =
      version.mounted === undefined ? version.bodyLimitBytes : version.mounted.route.bodyLimitBytes;
    if (own !== undefined && (largest === undefined || own > largest)) {
      largest = own;
    }
  }
  return largest;
}

/**
 * The most keys the root object of a JSON body may have before every version of the route surely
 * refuses it at `$` (nvl-1018): `INPUT_MAX_KEYS` and the most fields a version takes from another
 * source than the body, the bound `inputOf` refuses past without a copy. `undefined`, so every body
 * is parsed, when one version could take more: its input is no type of fields or takes the body
 * whole, it reads a body of a media type of its own (`@InputFor`), it runs in a worker, or its lazy
 * controller is not loaded yet; and before the config is loaded.
 */
function rootKeyLimitOf(versions: readonly RouteVersion[]): number | undefined {
  if (!config.isLoaded) {
    return undefined;
  }
  let others = 0;
  for (const version of versions) {
    const mounted = version.mounted;
    if (
      version.isolated !== undefined ||
      mounted?.inputKind !== 'fields' ||
      mounted.defaultSource !== 'body' ||
      mounted.inputsFor.size > 0 ||
      mounted.sources.some((s) => s.isWhole === true)
    ) {
      return undefined;
    }
    others = Math.max(others, mounted.elsewhere.size);
  }
  return config.get(InputConfig).maxKeys + others;
}

/**
 * The file fields of a route's versions, by form field (server-490): a field several versions
 * take has the largest of their `maxSizeBytes` and `maxCount`, none when one of them has none. `undefined` (any
 * field) while a lazy controller of a method with a body is not loaded, as its fields are not
 * known yet, and for an input that is not a type with fields (`@RawInput`, `unknown`), whose
 * handler reads the files of the request itself; the checks after the read (`checkUploads`) run
 * either way.
 */
function uploadFieldsOf(
  versions: readonly RouteVersion[],
): ReadonlyMap<string, UploadField> | undefined {
  const fields = new Map<string, UploadField>();
  for (const version of versions) {
    if (version.isolated !== undefined) {
      // The files of a form cannot cross into a worker: it takes none.
      continue;
    }
    if (version.mounted === undefined) {
      if (BODYLESS_METHODS.includes(version.method)) {
        continue;
      }
      return undefined;
    }
    if (version.mounted.inputKind !== 'fields') {
      // Its input is the request or a value as it is: the handler reads the files itself.
      return undefined;
    }
    for (const source of version.mounted.sources) {
      if (source.source !== 'upload') {
        continue;
      }
      const known = fields.get(source.key);
      const maxSizeBytes =
        known === undefined
          ? source.maxSizeBytes
          : known.maxSizeBytes === undefined || source.maxSizeBytes === undefined
            ? undefined
            : Math.max(known.maxSizeBytes, source.maxSizeBytes);
      const maxCount =
        known === undefined
          ? source.maxCount
          : known.maxCount === undefined || source.maxCount === undefined
            ? undefined
            : Math.max(known.maxCount, source.maxCount);
      fields.set(source.key, {
        field: known?.field ?? source.field,
        ...(maxSizeBytes === undefined ? {} : { maxSizeBytes }),
        ...(maxCount === undefined ? {} : { maxCount }),
      });
    }
  }
  return fields;
}

/**
 * The HTTP side of the application: at startup it finds the controllers, compiles their routes
 * once and hands them to the HTTP server provider; for each request it builds the handler's
 * input from the request's parts and turns the result into an answer.
 */
export interface HttpServer {
  /**
   * Whether no warm-up of `SERVER_SHOULD_WARM_UP` is running (server-537): `false` from `listen`
   * until every route is warmed up, `true` otherwise, also with the option off. The startup probe
   * of `@leyyo/app-infra` waits for it, so no request competes with the warm-up.
   */
  readonly isWarm: boolean;
  /**
   * The routes mounted so far, with their full paths: the controllers' (one per version), then
   * the added ones.
   */
  readonly routes: readonly { readonly method: HttpMethod; readonly path: string }[];
  /**
   * The mounted routes of the controllers with their class and method (one per version), for
   * links to a route by its handler (`signedRoutes`). A route of a lazy controller not loaded yet
   * has no class, only the FQN of its controller.
   */
  readonly controllerRoutes: readonly {
    /** The controller; `undefined` while it is a lazy one not loaded yet. */
    readonly owner: AnyClass | undefined;
    /** The FQN of a lazy controller (`@Lazy()`); `undefined` for one loaded at start. */
    readonly fqn: string | undefined;
    readonly member: string;
    readonly method: HttpMethod;
    readonly path: string;
  }[];
  /**
   * Adds a route that is not a controller's (a GraphQL endpoint, a document) to the attached
   * HTTP server and to the router, so `dispatch` (bulk) answers it like a controller's route.
   * Called before the server starts; its path is full, context path included.
   * The path below the context path must not be under `/leyyo/` (Leyyo's own endpoints). A route
   * whose method and shape are taken already (the same path, a trailing `/` ignored, or other
   * parameter names) is never reached: it is a developer warning (`leyyo.server.route.duplicate`,
   * `leyyo.server.route.ambiguous`) and is not added.
   * Its `bodyLimitBytes` (server-395) replaces the server's limits for it, as `@BodyLimit` does.
   * @throws {DeveloperError} `leyyo.http.no-server` without an HTTP server,
   * `leyyo.http.reserved-path` for a path under `/leyyo/`, `leyyo.http.invalid-body-limit` for a
   * `bodyLimitBytes` that is not a whole number from 1.
   */
  addRoute(route: HttpProviderRoute): void;
  /**
   * Compiles the routes of the controllers (`controllers`, or else every `@Controller` class of
   * `container`, the global one by default) and registers them with the attached HTTP server
   * provider. The lifecycle does it when the application gets ready, with the container of the
   * application, so an application with its own `classes` mounts only its own. A route
   * whose path below the context path is under `/leyyo/` is refused unless its controller is
   * Leyyo's (its FQN starts with `leyyo.`) or the route is of a contract of Leyyo it extends.
   *
   * Routes are matched by specificity on every provider (`compareRoutePaths`). The checks of
   * `routeChecks` run once per route and never stop the start: a second route of a method, shape
   * and version taken already is a warning and is not mounted; a route that cannot work, or one
   * without security in production or staging, is a warning and is closed (it answers a developer error).
   *
   * A lazy controller (`@Lazy() @Controller`, its record in `lazyRecords.of('controller')`,
   * registered by `src/leyyo/gen/lazy.ts`) is mounted after the others from its record, importing
   * nothing: its routes are known, reported on the hub and taken by the provider at start. The first
   * call of any of them loads the class (through its unit, once, shared by concurrent calls),
   * compares it with its record (`lazyRecords.verify`: a stale record is a developer warning),
   * compiles its handlers and runs the checks of its routes (the input, security, signed links),
   * then answers; a load that fails answers that call with a hidden 500 and the next call loads
   * again. One loaded at start (`LEYYO_LAZY=off`, or imported by other code) is mounted from its
   * class, as any controller, and compared with its record. A lazy controller never serves a path
   * under `/leyyo/`. One of `@Lazy() @Isolated()` (its record says `isolated`) is never loaded here:
   * every call runs in a worker of its own (`isolated.run` of `@leyyo/core`), which loads the class,
   * mounts the route with its checks and the middleware of the application (`pipeline.use`, added
   * again by FQN; a route whose middleware cannot be added stays closed) and answers; the client's
   * abort ends the worker. Its routes take no files and answer no streams
   * (`leyyo.http.isolated-event-stream` at start, `leyyo.http.isolated-stream` for a stream answer).
   * The body limit of a route of a lazy or isolated controller (`@BodyLimit`) comes from its record
   * until its class is loaded (server-633); a class that declares another one is a stale record,
   * and its own limit holds from then on.
   * @throws {DeveloperError} `leyyo.http.no-server`, `leyyo.http.reserved-path`, and the errors
   * of `compileHandler`; `leyyo.http.lazy-without-unit` for a record no unit lists,
   * `leyyo.http.invalid-body-limit` for a recorded body limit that is not a whole number from 1.
   */
  mount(
    options?: CompileOptions & { readonly controllers?: readonly AnyClass[] },
  ): HttpServerProvider | undefined;
  /**
   * Loads every lazy controller (`@Lazy() @Controller`) not loaded yet, through the load of its
   * first call (`mount`): one per controller, shared with the calls that load it meanwhile, with
   * the same checks; the loads run side by side. A load that fails is logged as an error (`a lazy
   * controller could not be loaded`), never thrown, and the next call or `loadLazy` loads it again.
   * For what is built from every controller when it is asked for (the OpenAPI document): its
   * classes exist only once they are loaded. Nothing to load without lazy controllers.
   * @returns The FQNs of the lazy controllers loaded now or before (`loaded`) and of those whose
   * load failed (`failed`), in the order they were mounted.
   */
  loadLazy(): Promise<{ readonly loaded: readonly string[]; readonly failed: readonly string[] }>;
  /**
   * Starts the HTTP server provider (after `mount`) once: a second call while it starts, or after
   * it listens, gets the same start; a failed start is forgotten, so the next call tries again.
   */
  listen(): Promise<void>;
  /**
   * Answers a request through the mounted routes without a network, with the same input
   * pipeline, policies and answers as a request the provider takes; 404 when no route matches, and
   * for an internal route of a server with an internal port.
   * The path is full, context path included; a path parameter that is not valid percent-encoding
   * answers 400. Used to run requests inside a request (bulk). A stream answer is read to its end
   * within the server's `requestTimeoutMs`, and within `limits.maxBytes` when given (past them
   * `StreamBufferTooLargeError`, 507, without reading the rest).
   */
  dispatch(request: FunctionRequest, limits?: Pick<BufferLimits, 'maxBytes'>): Promise<HttpReply>;
  /**
   * Stops taking requests and waits for the running ones within the close budget. If a pending
   * start outlasts its share of the budget, cleanup begins and runs again if the listener opens late.
   */
  close(options?: HttpCloseOptions): Promise<void>;
  /** Forgets the mounted routes. Only for tests. */
  $testReset(): void;
}

class HttpServerImpl implements HttpServer {
  private _provider: HttpServerProvider | undefined;
  /** The start of the provider, while it runs or once it listens; see `listen`. */
  private _listening: Promise<void> | undefined;
  private _closing = new WeakMap<HttpServerProvider, Promise<void>>();
  /** The running warm-up (`_warmUp`), by identity: a new one replaces it; `undefined` when none runs. */
  private _warming: object | undefined;
  /** The versions of the controllers' routes mounted so far, eager and lazy. */
  private _versions: RouteVersion[] = [];
  /** The loads of the lazy controllers mounted from their records, by FQN; see `loadLazy`. */
  private _lazyLoads = new Map<string, () => Promise<LoadedController>>();
  private _router = new HttpRouter();
  /** The `where` shared by the route problems of the mount that runs; none outside a mount. */
  private _reportPlace: ReportPlace | undefined;
  /** Routes added with `addRoute`, by their shape (`POST /orders-api/graphql`). */
  private _added = new Map<string, HttpProviderRoute>();
  /**
   * The routes mounted so far by their shape: `GET /orders/:` for an added route (every version),
   * `GET /orders/: v2` for a controller's; for the warning of a second route of the same shape.
   */
  private _taken = new Map<string, ConflictingRoute & { readonly target?: WarningTarget }>();
  /** The mounted routes by method, path in lower case and version, for the case twins. */
  private _lowered = new Map<string, ConflictingRoute>();

  constructor() {
    // A hub attached after the mount reads the routes again; without one nothing is read.
    callEndpointTool.registerSource('http', 'server', () => this._endpoints());
  }

  get isWarm(): boolean {
    return this._warming === undefined;
  }

  get routes(): readonly { readonly method: HttpMethod; readonly path: string }[] {
    return [
      ...this._versions.map((v) => ({ method: v.method, path: v.fullPath })),
      ...[...this._added.values()].map((r) => ({ method: r.method, path: r.path })),
    ];
  }

  get controllerRoutes(): readonly {
    readonly owner: AnyClass | undefined;
    readonly fqn: string | undefined;
    readonly member: string;
    readonly method: HttpMethod;
    readonly path: string;
  }[] {
    return this._versions.map((v) => ({
      owner: v.mounted?.owner,
      fqn: v.fqn,
      member: v.member,
      method: v.method,
      path: v.fullPath,
    }));
  }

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
    // Before the route takes its shape, so a refused one leaves nothing behind.
    routeBodyLimit.check(route);
    const below = reservedPath.belowOf(server.contextPath, path);
    reservedPath.check(below, route, 'httpServer.addRoute', route.owner);
    const shape = shapeOf(route.method, path);
    const taken = this._takenOf(shape, undefined);
    if (taken !== undefined) {
      routeChecks.report(
        routeChecks.conflictOf(taken, {
          method: route.method,
          path,
          where: 'httpServer.addRoute',
        }),
        route.owner === undefined ? undefined : { cls: route.owner },
        false,
      );
      return;
    }
    this._taken.set(shape, { method: route.method, path, where: 'httpServer.addRoute' });
    // Reported on the hub like a controller's route: declared now, observed at its first call.
    const observe = this._declare(route.method, path, server.tech);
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

  mount(
    options: CompileOptions & { readonly controllers?: readonly AnyClass[] } = {},
  ): HttpServerProvider | undefined {
    const controllers =
      options.controllers ?? (options.container ?? globalContainer).classesBy(controllerDef);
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
    // The route problems of this mount read one stack for their `where` (server-533).
    this._reportPlace = {};
    // The versions of one method and path answer through one route of the provider.
    const groups = new Map<string, [RouteVersion, ...RouteVersion[]]>();
    // The records of the lazy controllers, by FQN; one whose class is among the controllers is
    // mounted from its class, compared with its record.
    const recorded = new Map(lazyRecords.of('controller').map((r) => [r.fqn, r]));
    for (const cls of controllers) {
      const hostOptions = this._optionsOf(cls);
      const isCaseInsensitive = hostOptions?.isCaseInsensitive ?? server.isCaseInsensitive;
      const routes = routesOf(cls, this._basePathOf(hostOptions));
      // Read only when there are records: a missing FQN read is fixed as missing.
      const fqn = recorded.size === 0 ? undefined : getFqn(cls);
      if (fqn !== undefined && recorded.delete(fqn)) {
        lazyRecords.verify(fqn, this._recordDataOf(cls, hostOptions, routes));
      }
      for (const route of routes) {
        const fullPath = joinPath(server.contextPath, route.path);
        const where = `${cls.name}.${route.member}`;
        reservedPath.check(route.path, { method: route.method, path: fullPath }, where, cls);
        const target: WarningTarget = { cls, member: route.member };
        if (!this._claim(route.method, fullPath, route.version, where, target)) {
          continue;
        }
        const uploadStorage = this._uploadStorageOf(server, cls, route, where);
        const observe = this._declare(route.method, fullPath, server.tech, where);
        const mounted: MountedRoute = {
          ...this._mountRoute(route, fullPath, cls, options, where, observe),
          uploadStorage,
        };
        this._addVersion(
          groups,
          server,
          {
            method: route.method,
            fullPath,
            member: route.member,
            version: route.version,
            params: route.params,
            uploadStorage,
            ...(streamBodyReader.isStreamed(cls, route.member) ? { isBodyStreamed: true } : {}),
            observe,
            fqn: undefined,
            mounted,
            load: () => Promise.resolve(mounted),
          },
          {
            owner: cls,
            isCaseInsensitive,
            isEventStream: route.eventStream !== undefined,
            isInternal: hostOptions?.isInternal === true,
          },
        );
      }
    }
    // The lazy controllers not loaded: mounted from their records, importing nothing.
    for (const record of recorded.values()) {
      this._mountRecord(record, server, options, groups);
    }
    if (this._versions.some((v) => v.uploadStorage !== 'memory')) {
      // The temp files a crash left behind; never awaited, the routes serve meanwhile (the files
      // of this process are newer than its start and stay).
      void uploadFiles.sweep(server.uploadTempDir);
    }
    // Loaded only when they will be needed, so a plain application never loads them (its cold
    // start); without a preload the first request that needs one loads it.
    if (server.queryMode === 'nested') {
      preloadNestQuery();
    }
    if (this._versions.some((v) => v.mounted?.sources.some((f) => f.source === 'upload'))) {
      preloadMultipart();
    }
    this._provider = server;
    // A lazy controller loaded later finds its own `where`.
    this._reportPlace = undefined;
    return server;
  }

  /** The options `@Controller` gives a class; `undefined` without any. */
  private _optionsOf(cls: AnyClass): ControllerOptions | undefined {
    const [host] = registry.decoratorsOf(cls, { def: controllerDef });
    return host?.options as ControllerOptions | undefined;
  }

  /** The base path of a controller without `@HttpApi`: `path` of its `@Controller`, read now. */
  private _basePathOf(options: ControllerOptions | undefined): string {
    const given = options?.path ?? '';
    const read = typeof given === 'function' ? given() : given;
    // A path from config may come without its leading slash: `infra/metrics`.
    return read === '' || read.startsWith('/') ? read : `/${read}`;
  }

  /**
   * The declaration of a loaded controller in the shape of its record (`ControllerRecordData`), in
   * the order of `leyyo extract`, so `lazyRecords.verify` compares the two.
   */
  private _recordDataOf(
    cls: AnyClass,
    options: ControllerOptions | undefined,
    routes: readonly HttpRoute[],
  ): ControllerRecordData {
    // The security of an isolated route is in its record: the main thread authenticates it.
    const isIsolated = registry.has(cls, registry.get(Isolated));
    const recorded = routes.map((r): RecordedRoute => {
      const storage = uploadFiles.storageOf(cls, r.member);
      const security = isIsolated ? isolatedCaller.recordOf(cls, r.member) : undefined;
      return {
        member: r.member,
        method: r.method,
        path: r.path,
        version: r.version,
        ...(r.eventStream === undefined ? {} : { isEventStream: true as const }),
        ...(storage === undefined ? {} : { uploadStorage: storage }),
        ...(r.bodyLimitBytes === undefined ? {} : { bodyLimitBytes: r.bodyLimitBytes }),
        ...(security === undefined ? {} : { security }),
      };
    });
    const sorted = recorded.sort((a, b) => {
      const [left, right] = [routeKeyOf(a), routeKeyOf(b)];
      return left < right ? -1 : left > right ? 1 : 0;
    });
    return { options: options ?? {}, routes: sorted };
  }

  /**
   * Takes the method, shape and version of a route for it; `false`, with the warning of the
   * conflict (`routeChecks.conflictOf`), when another route took them already: no request would
   * reach it, so it is not mounted.
   */
  private _claim(
    method: HttpMethod,
    fullPath: string,
    version: number,
    where: string,
    target: WarningTarget | undefined,
  ): boolean {
    const shape = shapeOf(method, fullPath);
    const self: ConflictingRoute = { method, path: fullPath, version, where };
    const other = this._takenOf(shape, version);
    if (other !== undefined) {
      routeChecks.report(routeChecks.conflictOf(other, self), target, false);
      return false;
    }
    this._taken.set(`${shape} v${String(version)}`, self);
    // A path that differs from a mounted one only in case: advice, both run (server-24).
    const lowered = `${method} ${fullPath.toLowerCase()} v${String(version)}`;
    const twin = this._lowered.get(lowered);
    if (twin === undefined) {
      this._lowered.set(lowered, self);
    } else if (twin.path !== fullPath) {
      routeChecks.report(routeChecks.caseTwinOf(twin, self), target, false);
    }
    return true;
  }

  /** Declares a route on the hub (`callEndpointTool`); the function marks it observed. */
  private _declare(
    method: HttpMethod,
    fullPath: string,
    tech: string,
    handler?: string,
  ): () => void {
    const endpoint = this._endpointOf(method, fullPath, tech, handler);
    callEndpointTool.declare(endpoint);
    return callEndpointTool.observer(endpoint);
  }

  /** A mounted route as the call endpoint the hub is told. */
  private _endpointOf(
    method: HttpMethod,
    fullPath: string,
    tech: string,
    handler?: string,
  ): CallEndpointInput {
    return {
      area: 'http',
      tech,
      role: 'server',
      method,
      target: fullPath,
      ...(handler === undefined ? {} : { handler }),
    };
  }

  /**
   * The class and the method of a route, `OrderController.confirm`; the class of a lazy controller
   * is the last part of its FQN until it is loaded.
   */
  private _handlerOf(owner: AnyClass | undefined, fqn: string | undefined, member: string): string {
    return `${owner?.name ?? fqn?.split('.').at(-1) ?? 'unknown'}.${member}`;
  }

  /**
   * The mounted routes as call endpoints, read by `callEndpointTool` when the hub gets its
   * transport after the mount (leyyo/common-mono `docs/hooks.md`, section 9): from `controllerRoutes`, which
   * the server keeps anyway, never a list of its own.
   */
  private _endpoints(): CallEndpointInput[] {
    const server = provider.find(HttpServerProvider);
    if (server === undefined) {
      return [];
    }
    return [
      ...this.controllerRoutes.map((r) =>
        this._endpointOf(r.method, r.path, server.tech, this._handlerOf(r.owner, r.fqn, r.member)),
      ),
      ...[...this._added.values()].map((r) => this._endpointOf(r.method, r.path, server.tech)),
    ];
  }

  /**
   * Adds a version of a route: the first of its method and shape gets a route of the provider, the
   * later ones join it.
   */
  private _addVersion(
    groups: Map<string, [RouteVersion, ...RouteVersion[]]>,
    server: HttpServerProvider,
    version: RouteVersion,
    route: {
      readonly owner?: AnyClass;
      readonly isCaseInsensitive: boolean;
      readonly isEventStream: boolean;
      readonly isInternal?: boolean;
    },
  ): void {
    this._versions.push(version);
    const shape = shapeOf(version.method, version.fullPath);
    const group = groups.get(shape);
    if (group !== undefined) {
      group.push(version);
      return;
    }
    const versions: [RouteVersion, ...RouteVersion[]] = [version];
    groups.set(shape, versions);
    const providerRoute: HttpProviderRoute = {
      method: version.method,
      path: version.fullPath,
      ...(route.owner === undefined ? {} : { owner: route.owner }),
      // Read per request: the later versions join the group after it is built, and a lazy
      // controller tells once it is loaded.
      get acceptsUploads(): boolean {
        return versions.some((v) => acceptsUploadsOf(v));
      },
      get uploadFields(): ReadonlyMap<string, UploadField> | undefined {
        return uploadFieldsOf(versions);
      },
      isEventStream: route.isEventStream,
      // A body comes as a stream only when every version of the route takes it so (file-234).
      get isBodyStreamed(): boolean {
        return versions.every((v) => v.isBodyStreamed === true);
      },
      // The largest `@BodyLimit` of the versions (server-395), a lazy one's from its record until
      // its class loads (server-633): the body is read before a version is picked.
      get bodyLimitBytes(): number | undefined {
        return bodyLimitOf(versions);
      },
      get rootKeyLimit(): number | undefined {
        return rootKeyLimitOf(versions);
      },
      ...(route.isCaseInsensitive ? { isCaseInsensitive: true } : {}),
      ...(route.isInternal === true ? { isInternal: true } : {}),
      ...(version.uploadStorage === 'memory' ? {} : { uploadStorage: version.uploadStorage }),
      handle: (request) => this._handle(versions, request),
    };
    this._router.add(providerRoute);
    server.addRoute(providerRoute);
  }

  /**
   * Mounts the routes of a lazy controller from its record, importing nothing: the class is loaded
   * by the first call of any of them (`_lazyController`).
   * @throws {DeveloperError} `leyyo.http.lazy-without-unit`, `leyyo.http.reserved-path`,
   * `leyyo.http.invalid-body-limit` for a recorded body limit that is not a whole number from 1.
   */
  private _mountRecord(
    record: LazyRecord,
    server: HttpServerProvider,
    options: CompileOptions,
    groups: Map<string, [RouteVersion, ...RouteVersion[]]>,
  ): void {
    // The record holds what the decorators were given; the server knows its shape.
    const data = record.data as Partial<ControllerRecordData>;
    const isCaseInsensitive = data.options?.isCaseInsensitive ?? server.isCaseInsensitive;
    const slots = new Map<string, RecordedSlot>();
    const host = this._lazyController(record.fqn, server, options, slots);
    host.check();
    const name = record.fqn.slice(record.fqn.lastIndexOf('.') + 1);
    const container = options.container;
    const loadHost = (): Promise<LoadedController> =>
      host.load(container === undefined ? {} : { container });
    // The core registers an isolated record only with its URL.
    const target: IsolatedTarget | undefined =
      record.isolated === true && record.url !== undefined
        ? { fqn: record.fqn, url: record.url }
        : undefined;
    if (target === undefined) {
      this._lazyLoads.set(record.fqn, loadHost);
    }
    for (const r of data.routes ?? []) {
      const fullPath = joinPath(server.contextPath, r.path);
      const where = `${name}.${r.member}`;
      if (target !== undefined && r.isEventStream === true) {
        throw setupError(
          'leyyo.http.isolated-event-stream',
          `${r.method} ${fullPath} of the isolated controller ${record.fqn} is an @EventStream route`,
          {
            controller: record.fqn,
            route: `${r.method} ${fullPath}`,
            target: where,
            hint: 'An isolated controller answers each call in a worker that ends after the call; its answer crosses to the main thread whole, so a stream of events cannot.',
            fix: 'Move the @EventStream route to a controller that is not @Isolated(), or leave @Isolated() off.',
          },
        );
      }
      // The class is not known before it loads, so neither is a contract of Leyyo it extends.
      reservedPath.check(r.path, { method: r.method, path: fullPath }, where);
      // A record edited by hand: its limit is checked as an added route's (server-633).
      routeBodyLimit.check({ method: r.method, path: fullPath, bodyLimitBytes: r.bodyLimitBytes });
      if (!this._claim(r.method, fullPath, r.version, where, undefined)) {
        continue;
      }
      // Whether the route takes files is known once its class is loaded; without a disk its files
      // stay in memory until then, and a route that keeps them in temp files is closed then.
      const storage = r.uploadStorage ?? server.uploadStorage;
      const uploadStorage = storage === 'memory' || server.canWriteTempFiles ? storage : 'memory';
      const observe = this._declare(
        r.method,
        fullPath,
        server.tech,
        this._handlerOf(undefined, record.fqn, r.member),
      );
      const key = routeKeyOf(r);
      slots.set(key, { fullPath, observe, uploadStorage });
      const version: RouteVersion = {
        method: r.method,
        fullPath,
        member: r.member,
        version: r.version,
        params: paramsOfPath(r.path),
        uploadStorage,
        observe,
        fqn: record.fqn,
        ...(r.bodyLimitBytes === undefined ? {} : { bodyLimitBytes: r.bodyLimitBytes }),
        ...(target === undefined
          ? {}
          : {
              isolated: {
                ...target,
                key,
                ...(r.security === undefined ? {} : { security: r.security }),
              },
            }),
        get mounted(): MountedRoute | undefined {
          return host.loaded?.get(key);
        },
        load: async () => {
          if (target !== undefined) {
            throw new DeveloperError(
              'leyyo.http.isolated-not-loaded',
              `${r.method} ${fullPath} of the isolated controller ${record.fqn} is never loaded on the main thread`,
              {
                controller: record.fqn,
                route: `${r.method} ${fullPath}`,
                hint: 'Every call of an isolated controller runs in a worker of its own, which loads the class; the main thread keeps only its record.',
                fix: 'Leave @Isolated() off the controller to load it on the main thread.',
              },
            );
          }
          const loaded = await loadHost();
          const mounted = loaded.get(key);
          if (mounted === undefined) {
            throw new DeveloperError(
              'leyyo.http.lazy-route-missing',
              `${r.method} ${fullPath} of the lazy controller ${record.fqn} is not a route of its class`,
              {
                controller: record.fqn,
                route: `${r.method} ${fullPath}`,
                target: where,
                hint: 'The route was mounted at start from the record of the controller; its class, loaded since, serves no such route, so leyyo extract was not run after the class changed.',
                fix: 'Run leyyo extract (npm run dev keeps it fresh) and start again; leyyo extract --check in the commit hook and the CI catches it before.',
              },
            );
          }
          return mounted;
        },
      };
      this._addVersion(groups, server, version, {
        isCaseInsensitive,
        isEventStream: r.isEventStream === true,
        isInternal: data.options?.isInternal === true,
      });
    }
  }

  /**
   * The lazy host of a controller (`lazyHost` of `@leyyo/core`): loads its unit on the first call of
   * one of its routes and prepares the routes its record mounted (`slots`).
   */
  private _lazyController(
    fqn: string,
    server: HttpServerProvider,
    options: CompileOptions,
    slots: ReadonlyMap<string, RecordedSlot>,
  ): LazyHost<LoadedController> {
    return lazyHost<LoadedController>(fqn, {
      errors: {
        invalid: (controller) =>
          new DeveloperError(
            'leyyo.http.invalid-lazy-controller',
            `Invalid FQN of a lazy controller: ${controller}`,
            {
              controller,
              hint: 'A lazy controller is known by the FQN of its class, the entry of the unit that imports its file; the FQN is a dotted name.',
              fix: "Give the class its FQN (@Fqn('velo.orders.OrderController')) and run leyyo extract; never edit src/leyyo/gen/lazy.ts by hand.",
            },
          ),
        unlisted: (controller) =>
          setupError(
            'leyyo.http.lazy-without-unit',
            `The lazy controller ${controller} is the entry of no unit`,
            {
              controller,
              hint: 'A lazy controller is imported through the catalog of @leyyo/core, which finds its file by the entry of a unit; its record defines one, so none lists the FQN only when the record was registered by hand.',
              fix: 'Run leyyo extract and import src/leyyo/gen/lazy.ts in the entry of the application; never register a record by hand.',
            },
          ),
        loadFailed: (e, controller) =>
          DeveloperError.from(e, `The lazy controller ${controller} could not be loaded`, {
            $code: 'leyyo.http.lazy-load-failed',
            controller,
            hint: 'A lazy controller is imported through the entry of its unit on the first call of one of its routes; the import failed (a missing module, an error at its top level, a dependency of the unit). That call is answered with a 500 and the next call loads again.',
            fix: `Check that the module of ${controller} loads on its own, and run leyyo extract when its file moved.`,
          }),
      },
      prepare: (target, controller) =>
        this._prepareLazy(target, controller, server, options, slots),
      onLoaded: (loaded, loadMs) => {
        log.info('lazy controller loaded', { controller: fqn, routes: loaded.size, loadMs });
      },
    });
  }

  /**
   * Prepares the class the catalog gave for a lazy controller: compares it with its record and
   * mounts the routes its record mounted at start, with their checks (`_mountRoute`).
   * @throws {DeveloperError} `leyyo.http.lazy-not-a-controller`, and the errors of
   * `compileHandler`.
   */
  private _prepareLazy(
    target: object,
    fqn: string,
    server: HttpServerProvider,
    options: CompileOptions,
    slots: ReadonlyMap<string, RecordedSlot>,
  ): LoadedController {
    const cls = target as AnyClass;
    if (typeof target !== 'function' || !registry.has(cls, controllerDef)) {
      throw new DeveloperError(
        'leyyo.http.lazy-not-a-controller',
        `The lazy controller ${fqn} is not a class of @Controller`,
        {
          controller: fqn,
          hint: 'The record of a lazy controller names its class by FQN; the catalog gave a target with that FQN which is no controller.',
          fix: `@Fqn('${fqn}')\n@Lazy()\n@Controller()\nexport class OrderController extends OrderApi { ... }\nthen run leyyo extract.`,
        },
      );
    }
    const hostOptions = this._optionsOf(cls);
    const routes = routesOf(cls, this._basePathOf(hostOptions));
    // The class keeps the declaration: compared with its record, a stale one is a warning.
    lazyRecords.verify(fqn, this._recordDataOf(cls, hostOptions, routes));
    const loaded = new Map<string, MountedRoute>();
    for (const route of routes) {
      const key = routeKeyOf(route);
      const slot = slots.get(key);
      if (slot === undefined) {
        // Not in the record (stale), or not mounted (a conflict): no request reaches it.
        continue;
      }
      const where = `${cls.name}.${route.member}`;
      let storageError: DeveloperError | undefined;
      try {
        this._uploadStorageOf(server, cls, route, where);
      } catch (e) {
        if (!(e instanceof DeveloperError)) {
          throw e;
        }
        storageError = e;
      }
      const mounted = this._mountRoute(route, slot.fullPath, cls, options, where, slot.observe);
      loaded.set(key, {
        ...mounted,
        uploadStorage: slot.uploadStorage,
        closed: mounted.closed ?? storageError,
      });
    }
    return loaded;
  }

  /**
   * Where the files of a route's forms are kept: `@UploadStorage` of the route or its controller,
   * else the server's `uploadStorage`.
   * @throws {DeveloperError} `leyyo.http.upload-storage-unsupported` for temp files on a server
   * without a disk (`canWriteTempFiles`), when the route takes files.
   */
  private _uploadStorageOf(
    server: HttpServerProvider,
    cls: AnyClass,
    route: HttpRoute,
    where: string,
  ): UploadStorageMode {
    const storage = uploadFiles.storageOf(cls, route.member) ?? server.uploadStorage;
    if (storage === 'memory' || server.canWriteTempFiles) {
      return storage;
    }
    let takesFiles = false;
    try {
      takesFiles = inputShapes
        .of(route, inputShapes.defaultSourceOf(route.method))
        .sources.some((f) => f.source === 'upload');
    } catch {
      // A route whose sources cannot be read is closed by its own check (`_mountRoute`).
    }
    if (!takesFiles) {
      return 'memory';
    }
    throw setupError(
      'leyyo.http.upload-storage-unsupported',
      `${where} keeps its uploads in temp files, but the HTTP server ${server.label} has no disk`,
      {
        target: where,
        provider: server.label,
        hint: 'A runtime without a file system (an edge runtime) cannot write temp files; the files of a form stay in memory there.',
        fix: "Leave uploadStorage at 'memory' for this server (.http({ uploadStorage }) and @UploadStorage), or run the service on a server with a disk.",
      },
    );
  }

  async loadLazy(): Promise<{
    readonly loaded: readonly string[];
    readonly failed: readonly string[];
  }> {
    const results = await Promise.all(
      [...this._lazyLoads].map(async ([fqn, load]) => {
        try {
          await load();
          return { fqn, isLoaded: true };
        } catch (e) {
          log.error('a lazy controller could not be loaded', e, { controller: fqn });
          return { fqn, isLoaded: false };
        }
      }),
    );
    return {
      loaded: results.filter((r) => r.isLoaded).map((r) => r.fqn),
      failed: results.filter((r) => !r.isLoaded).map((r) => r.fqn),
    };
  }

  listen(): Promise<void> {
    const server = this._provider;
    if (server === undefined) {
      return Promise.resolve();
    }
    if (this._closing.has(server)) {
      return Promise.reject(new ServiceUnavailableError({ provider: server.label }));
    }
    if (this._listening !== undefined) {
      return this._listening;
    }
    const listening = server.listen().then(
      (address) => {
        if (this._listening !== listening) {
          return;
        }
        log.info('http server listening', {
          provider: server.label,
          port: address.port,
          routes: this._versions.length,
        });
        // A line per route only on a developer machine (the user, 2026-12-23): in a deployed
        // service they are noise in the logs, and `leyyo list route` reads them from the manifest.
        if (config.isLoaded && config.get(CommonConfig).deployEnv === 'development') {
          for (const version of this._versions) {
            log.info('route', {
              method: version.method,
              path: version.fullPath,
              ...(version.version === 1 ? {} : { version: version.version }),
            });
          }
        }
        loopWatch.start(config.isLoaded ? config.get(ServerConfig).loopHoldWarnMs : 1000);
        if (config.isLoaded && this._shouldWarmUp(config.get(ServerConfig).shouldWarmUp)) {
          this._warmUp(server);
        }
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

  /** `SERVER_SHOULD_WARM_UP` as given, else on outside `development` and `test` (nvl-1055). */
  private _shouldWarmUp(given: boolean | undefined): boolean {
    return given ?? !LOCAL_ENVIRONMENTS.includes(deployment.environment);
  }

  /**
   * Makes what the first call of each mounted route would make (`HandlerPlan.warm`), one route per
   * turn of the event loop, after `listen` (`SERVER_SHOULD_WARM_UP`, server-537), and before them
   * the first date format of the process (`_warmIntl`). Stops when the
   * server closes or is replaced; a route that fails is left for its first call, which meets the
   * same failure and answers it.
   */
  private _warmUp(server: HttpServerProvider): void {
    const warming = {};
    this._warming = warming;
    const done = (): void => {
      if (this._warming === warming) {
        this._warming = undefined;
      }
    };
    const plans = [
      ...new Set(
        this._versions
          .map((v) => v.mounted?.plan)
          .filter((p): p is MountedRoute['plan'] => p !== undefined),
      ),
    ];
    let index = 0;
    const next = (): void => {
      if (this._provider !== server || this._closing.has(server)) {
        done();
        return;
      }
      const plan = plans[index];
      index++;
      if (plan === undefined) {
        done();
        log.debug('routes warmed up', { routes: plans.length });
        return;
      }
      try {
        plan.warm();
      } catch {
        // Left for the first call of the route: it fails there the same way, with its answer.
      }
      // Not unref'd: an unref'd immediate lets the loop sleep in its poll phase until a timer
      // fires, so each route would wait for one (the loop watch's 100 ms).
      setImmediate(next);
    };
    setImmediate(() => {
      if (this._provider === server && !this._closing.has(server)) {
        this._warmIntl();
      }
      next();
    });
  }

  /**
   * Formats one date with a time zone, so the first `Intl.DateTimeFormat` of the process, which
   * loads Node's ICU time-zone data (about 10 ms), is not paid by the first call that shows a date
   * (luxon, date-fns-tz, `toLocaleString`, nvl-1053). NestJS pays it at start: its logger makes
   * its formatter when its module loads. A failure is left for that first call.
   */
  private _warmIntl(): void {
    try {
      new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', dateStyle: 'short' }).format(0);
    } catch {
      // Left for the first call that formats a date: it meets the same failure there.
    }
  }

  dispatch(
    request: FunctionRequest,
    limits: Pick<BufferLimits, 'maxBytes'> = {},
  ): Promise<HttpReply> {
    let found: RouteMatch | undefined;
    try {
      found = this._router.match(request.method, request.path);
    } catch (e) {
      return Promise.resolve(errorReply(e));
    }
    if (found === undefined || this._provider?.servesApart?.(found.route) === true) {
      return Promise.resolve(
        errorReply(new RouteNotFoundError({ method: request.method, path: request.path })),
      );
    }
    return found.route
      .handle({ ...request, method: found.route.method, params: found.params })
      .then((r) =>
        bufferReply(r, { ...limits, timeoutMs: this._provider?.requestTimeoutMs ?? 300_000 }),
      );
  }

  async close(options?: HttpCloseOptions): Promise<void> {
    const server = this._provider;
    if (server === undefined) {
      return;
    }
    const explicit = options?.timeoutMs;
    const timeoutMs =
      explicit !== undefined && Number.isFinite(explicit)
        ? Math.max(0, explicit)
        : Math.max(0, server.drainTimeoutMs) + 1000;
    loopWatch.stop();
    let pending = this._closing.get(server);
    if (pending === undefined) {
      const listening = this._listening;
      this._listening = undefined;
      const closingByProvider = this._closing;
      pending = this._closeProvider(server, listening, timeoutMs, explicit).finally(() => {
        closingByProvider.delete(server);
      });
      closingByProvider.set(server, pending);
    }
    if (await timeLimits.outlasts(pending, timeoutMs)) {
      log.warn('http server close did not finish in time', { provider: server.label, timeoutMs });
      void pending.catch((e: unknown) => {
        log.warn('http server close failed after its deadline', e, { provider: server.label });
      });
      return;
    }
    await pending;
  }

  private async _closeProvider(
    server: HttpServerProvider,
    listening: Promise<void> | undefined,
    timeoutMs: number,
    explicit: number | undefined,
  ): Promise<void> {
    const started = performance.now();
    const isLate = listening !== undefined && (await timeLimits.outlasts(listening, timeoutMs / 2));
    if (isLate) {
      const about = { provider: server.label };
      const forceClose = (): Promise<void> =>
        closing.quietly(() => server.close({ timeoutMs: 0 }), about);
      const lateClose = listening.then(forceClose, () => undefined);
      await Promise.all([forceClose(), lateClose]);
      return;
    }
    await server.close(
      explicit === undefined
        ? {}
        : { timeoutMs: Math.max(0, timeoutMs - (performance.now() - started)) },
    );
  }

  $testReset(): void {
    this._provider = undefined;
    this._listening = undefined;
    this._closing = new WeakMap();
    this._warming = undefined;
    this._versions = [];
    this._lazyLoads = new Map();
    this._router = new HttpRouter();
    this._added = new Map();
    this._taken = new Map();
    this._lowered = new Map();
  }

  /**
   * The route that took a method and shape already: for a controller's route of `version` an added
   * route or one of the same version; for an added route (`version` undefined) any.
   */
  private _takenOf(shape: string, version: number | undefined): ConflictingRoute | undefined {
    if (version !== undefined) {
      return this._taken.get(shape) ?? this._taken.get(`${shape} v${String(version)}`);
    }
    for (const [key, taken] of this._taken) {
      if (key === shape || key.startsWith(`${shape} v`)) {
        return taken;
      }
    }
    return undefined;
  }

  private _mountRoute(
    route: HttpRoute,
    fullPath: string,
    cls: AnyClass,
    options: CompileOptions,
    where: string,
    observe: () => void,
  ): Omit<MountedRoute, 'uploadStorage'> {
    const defaultSource: HttpSource = inputShapes.defaultSourceOf(route.method);
    let shape: InputShape = { kind: 'fields', sources: [], name: undefined };
    let sourceError: DeveloperError | undefined;
    try {
      shape = inputShapes.of(route, defaultSource);
    } catch (e) {
      if (!(e instanceof DeveloperError && e.code === 'leyyo.http.unknown-path-param')) {
        throw e;
      }
      sourceError = e;
    }
    const { sources } = shape;
    // The input of a body in a media type with an input type of its own (common-1987).
    const inputsFor = new Map<string, InputReading>();
    for (const mediaType of route.inputFor.keys()) {
      try {
        const other = inputShapes.of(route, defaultSource, mediaType);
        inputsFor.set(mediaType, {
          route,
          sources: other.sources,
          inputKind: other.kind,
          defaultSource,
          elsewhere: elsewhereOf(other.sources, defaultSource),
        });
      } catch (e) {
        if (!(e instanceof DeveloperError && e.code === 'leyyo.http.unknown-path-param')) {
          throw e;
        }
        sourceError ??= e;
      }
    }
    const plan = compileHandler(cls, route.member, options);
    const closed = this._check(route, fullPath, where, cls, plan, shape, sourceError);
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
      inputKind: shape.kind,
      defaultSource,
      elsewhere: elsewhereOf(sources, defaultSource),
      inputsFor,
      plan,
      writer,
      filters: [...httpErrorFilters.ofRoute(cls, route.member), ...(writer?.filters ?? [])],
      owner: cls,
      observe,
      closed,
      deprecation: deprecationOf(routeDeprecation.headersOf(cls, route.member)),
      label: `${route.method} ${fullPath}`,
    };
  }

  /**
   * Runs the checks of `routeChecks` on a route and warns of its problems: the error to close it
   * with, the first problem not silenced; `undefined` when the route runs. A route without
   * security is closed only where `routeChecks.shouldCloseUnsecured` says so.
   */
  private _check(
    route: HttpRoute,
    fullPath: string,
    where: string,
    cls: AnyClass,
    plan: ReturnType<typeof compileHandler>,
    shape: InputShape,
    sourceError: DeveloperError | undefined,
  ): DeveloperError | undefined {
    const checked = {
      route,
      fullPath,
      where,
      sources: sourceError === undefined ? shape.sources : undefined,
      ...(shape.name === undefined || shape.kind !== 'fields' ? {} : { inputName: shape.name }),
      ...(sourceError === undefined ? {} : { sourceError }),
    };
    const target: WarningTarget = { cls, member: route.member };
    // A route with `@Upload({ types })` and nothing to read the bytes of its files (server-t552).
    uploadContent.warnUnchecked(checked.sources, `${route.method} ${fullPath}`, target);
    // Advice only: the route runs as usual (server-24).
    for (const advice of routeChecks.adviceOf(checked)) {
      routeChecks.report(advice, target, false, this._reportPlace);
    }
    let closed: DeveloperError | undefined;
    for (const problem of routeChecks.problemsOf(checked)) {
      // Every problem is warned of; the first one not silenced closes the route.
      const error = routeChecks.report(problem, target, closed === undefined, this._reportPlace);
      closed ??= error;
    }
    const linkProblem = routeChecks.signedLinkProblemOf(checked, plan, () =>
      signedLinks.refusalOfMain(),
    );
    if (linkProblem !== undefined) {
      closed ??= routeChecks.report(linkProblem, target, true, this._reportPlace);
    }
    const hasOwnSecurity = this._optionsOf(cls)?.hasOwnSecurity === true;
    const anyCaller = hasOwnSecurity ? undefined : routeChecks.anyCallerAdviceOf(checked, plan);
    if (anyCaller !== undefined) {
      routeChecks.report(anyCaller, target, false, this._reportPlace);
    }
    const unsecured = hasOwnSecurity
      ? undefined
      : routeChecks.securityProblemOf(checked, cls, plan);
    if (unsecured !== undefined) {
      const error = routeChecks.report(
        unsecured,
        target,
        closed === undefined && routeChecks.shouldCloseUnsecured,
        this._reportPlace,
      );
      closed ??= error;
    }
    return closed;
  }

  /**
   * Answers a request with the version of the route it names (`mediaVersion.pick`); a version the
   * route does not have is answered by its first version's call, with its error (415, 406).
   */
  private _handle(
    versions: readonly [RouteVersion, ...RouteVersion[]],
    given: HttpRequest,
  ): Promise<HttpReply> {
    let request: HttpRequest;
    try {
      // Leyyo's own headers under an alias (`X-Idempotency-Key`, a provider's rename) are read by
      // their plain names from here on, by the middleware and the handler alike (RFC 6648).
      const headers = headerAliases.normalize(given.headers);
      request = headers === given.headers ? given : { ...given, headers };
    } catch (e) {
      // Rejected, never thrown: a provider reads the failure of a call from its promise.
      return Promise.reject(BaseError.cast(e));
    }
    // A call without files is the promise of `_handleCall` itself: an `async` function around it
    // would cost every request three more turns of the microtask queue (server-532). Without the
    // array of `Object.keys` too.
    return hasFiles(request)
      ? this._handleFiles(versions, request)
      : this._handleCall(versions, request);
  }

  /** `_handle` of a call with files of a form. */
  private async _handleFiles(
    versions: readonly [RouteVersion, ...RouteVersion[]],
    request: HttpRequest,
  ): Promise<HttpReply> {
    // The files of the form end with the call (server-375): its temp files are removed once its
    // answer is sent, also after an error, unless the handler moved them.
    let placed = request;
    let reply: HttpReply;
    try {
      placed = await this._placeFiles(versions, request);
      reply = await this._handleCall(versions, placed);
    } catch (e) {
      await uploadFiles.release(placed.files);
      throw e;
    }
    return uploadFiles.releaseAfter(reply, placed.files);
  }

  /**
   * The request with its files in the storage of its route (`uploadFiles.place`): a form read
   * whole (a function platform, an injected one) gets the same shape as one read on a port.
   */
  private async _placeFiles(
    versions: readonly [RouteVersion, ...RouteVersion[]],
    request: HttpRequest,
  ): Promise<HttpRequest> {
    const [first] = versions;
    const storage = first.uploadStorage;
    const files = await uploadFiles.place(request.files, {
      storage,
      dir: storage === 'memory' ? '' : (this._provider?.uploadTempDir ?? uploadFiles.dir),
    });
    return files === request.files ? request : { ...request, files };
  }

  /** `_handle` once the files of the call are in their storage. */
  private async _handleCall(
    versions: readonly [RouteVersion, ...RouteVersion[]],
    request: HttpRequest,
  ): Promise<HttpReply> {
    const server = this._provider;
    // The time of the answer is taken only for who reads it: the metrics, the access log or
    // `Server-Timing`; without them a request reads no clock here (prd.11, server-532).
    const isTimed =
      httpServerMetrics.isOn || accessLog.isOn || server?.finishSettings.isServerTiming === true;
    const started = isTimed ? performance.now() : 0;
    const [first] = versions;
    let picked = first;
    let refused: BaseError | undefined;
    const accept = request.headers['accept'];
    const contentType = request.headers['content-type'];
    // Headers without parameters name no version: version 1 when the route has it, without the
    // choice of `mediaVersion.pick` and its arrays (its own first check; common-1892).
    if (
      first.version !== 1 ||
      accept?.includes(';') === true ||
      contentType?.includes(';') === true
    ) {
      try {
        const version = mediaVersion.pick({
          method: first.method,
          path: first.fullPath,
          versions: versions.map((v) => v.version),
          accept,
          contentType,
        });
        picked = versions.find((v) => v.version === version) ?? first;
      } catch (e) {
        refused = BaseError.cast(e);
      }
    }
    picked.observe();
    // A mounted route goes on at once: no `await` of a load that already happened, and no object
    // for its result (server-532).
    const loaded =
      picked.isolated !== undefined
        ? {
            reply: await this._answerIsolated(
              picked,
              picked.isolated,
              paramsFor(picked, first, request),
              refused,
            ),
          }
        : picked.mounted === undefined
          ? await this._loadOf(picked, request)
          : undefined;
    let reply: HttpReply;
    if (loaded !== undefined && 'reply' in loaded) {
      reply = loaded.reply;
    } else {
      const mounted = loaded === undefined ? picked.mounted : loaded.mounted;
      if (mounted === undefined) {
        throw new DeveloperError(
          'leyyo.http.route.not-mounted',
          'the route was neither loaded nor mounted',
          {
            method: first.method,
            path: first.fullPath,
          },
        );
      }
      const answered = await this._answer(mounted, paramsFor(picked, first, request), refused);
      // A deprecated route says so in every answer, its errors too (RFC 9745, RFC 8594).
      reply =
        mounted.deprecation === undefined
          ? answered
          : {
              ...answered,
              headers: routeDeprecation.add(answered.headers, mounted.deprecation),
            };
    }
    if (answerLinks.links.length > 0) {
      // The links of the whole API (the OpenAPI document as `service-desc`), on every answer.
      reply = { ...reply, headers: linkHeader.add(reply.headers, answerLinks.links) };
    }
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
    const durationMs = isTimed ? performance.now() - started : 0;
    if (isTimed) {
      // The label is the path without its patterns: `/orders/:id`, not `/orders/:id(\\d+)`.
      const label = picked.fullPath.includes('(')
        ? routePath.plain(picked.fullPath)
        : picked.fullPath;
      httpServerMetrics.measured(request.method, label, reply.status, durationMs / 1000);
      accessLog.write(request, label, reply, durationMs);
    }
    if (server === undefined) {
      return reply;
    }
    // Awaited only when compressed: `await` of a plain value still costs a turn.
    const finished = replyFinisher.finish(reply, request, server.finishSettings, durationMs);
    return finished instanceof Promise ? await finished : finished;
  }

  /** The settings of the attached provider an answer reads. */
  private _settingsOf(): AnswerSettings {
    return {
      queryMode: this._provider?.queryMode,
      isBaggageTrusted: this._provider?.isBaggageTrusted,
      isPrecognitive: this._provider?.isPrecognitive,
    };
  }

  /**
   * Answers a call of a route of an isolated controller in a worker of its own
   * (`isolated.run` through the invoker `leyyo.http.route`): the worker loads the class, mounts the
   * route with its checks and answers as `_answer` does; the client's abort ends the worker. A
   * failure of the worker itself (it did not start, the module does not load) is logged here and
   * answered with a hidden 500; the errors of the call were answered in the worker.
   */
  private async _answerIsolated(
    version: RouteVersion,
    target: IsolatedTarget & { readonly key: string; readonly security?: RecordedSecurity },
    request: HttpRequest,
    refused: BaseError | undefined,
  ): Promise<HttpReply> {
    if (refused !== undefined) {
      return errorReply(refused, { request });
    }
    const { signal, files, ...rest } = request;
    if (Object.keys(files).length > 0) {
      // Its route takes no files (`acceptsUploads`); a request handed over whole may still carry them.
      return errorReply(
        new DeveloperError(
          'leyyo.http.isolated-files',
          `${version.method} ${version.fullPath} of the isolated controller ${target.fqn} got the files of a form`,
          {
            controller: target.fqn,
            route: `${version.method} ${version.fullPath}`,
            hint: 'An isolated controller answers in a worker; the files of a form (streams, temp files) cannot cross into it.',
            fix: 'Take the files in a controller that is not @Isolated() and hand the heavy work its bytes or paths through an @Isolated() class.',
          },
        ),
        { request },
      );
    }
    const middleware: { fqn: string; options: unknown }[] = [];
    const uncloned: string[] = [];
    for (const m of pipeline.middleware) {
      try {
        middleware.push({ fqn: m.def.fqn, options: structuredClone(m.options) });
      } catch {
        uncloned.push(m.def.fqn);
      }
    }
    const route = `${version.method} ${version.fullPath}`;
    const given = correlation.fromHeaders(request.headers);
    // The caller is authenticated here, in a context of the call the worker takes over: the
    // provider and its keys stay on this thread, only the verified caller crosses (common-1683).
    const run = async (): Promise<HttpReply> => {
      let crossing: Omit<HttpRequest, 'signal' | 'files'>;
      try {
        crossing = await isolatedCaller.authenticate(rest, target.security, {
          controller: target.fqn,
          member: version.member,
          route,
        });
      } catch (e) {
        // A refused caller never starts a worker.
        return errorReply(e, { request });
      }
      const call: IsolatedRouteCall = {
        request: crossing,
        fullPath: version.fullPath,
        settings: this._settingsOf(),
        middleware,
        uncloned,
      };
      return (await isolated.run({ fqn: target.fqn, url: target.url }, target.key, [call], {
        invoker: ROUTE_INVOKER,
        ...(signal === undefined ? {} : { signal }),
      })) as HttpReply;
    };
    try {
      return await (given === undefined
        ? asl.run('http', run)
        : asl.run('http', run, { correlationId: given }));
    } catch (e) {
      if (signal?.aborted === true) {
        // The client went away; nobody reads the answer.
        return errorReply(e, { request });
      }
      log.error('an isolated route failed in its worker', e, {
        route,
        controller: target.fqn,
      });
      return errorReply(e, { request });
    }
  }

  /**
   * In the worker of an isolated controller: mounts the route of `key` of the class with its checks
   * and answers the call as `_answer` does, with the middleware of the main thread's application.
   * @throws {DeveloperError} `leyyo.http.lazy-not-a-controller`, `leyyo.http.lazy-route-missing`.
   */
  async answerIsolated(cls: AnyClass, key: string, call: IsolatedRouteCall): Promise<HttpReply> {
    const fqn = getFqn(cls) ?? cls.name;
    if (!registry.has(cls, controllerDef)) {
      throw new DeveloperError(
        'leyyo.http.lazy-not-a-controller',
        `The isolated controller ${fqn} is not a class of @Controller`,
        {
          controller: fqn,
          hint: 'The record of an isolated controller names its class by FQN; the worker loaded a class with that FQN which is no controller.',
          fix: `@Fqn('${fqn}')\n@Lazy()\n@Isolated()\n@Controller()\nexport class ReportController { ... }\nthen run leyyo extract.`,
        },
      );
    }
    const options = this._optionsOf(cls);
    const route = routesOf(cls, this._basePathOf(options)).find((r) => routeKeyOf(r) === key);
    if (route === undefined) {
      throw new DeveloperError(
        'leyyo.http.lazy-route-missing',
        `${call.request.method} ${call.fullPath} of the isolated controller ${fqn} is not a route of its class`,
        {
          controller: fqn,
          route: `${call.request.method} ${call.fullPath}`,
          hint: 'The route was mounted at start from the record of the controller; its class serves no such route, so leyyo extract was not run after the class changed.',
          fix: 'Run leyyo extract (npm run dev keeps it fresh) and start again; leyyo extract --check in the commit hook and the CI catches it before.',
        },
      );
    }
    lazyRecords.verify(
      fqn,
      this._recordDataOf(cls, options, routesOf(cls, this._basePathOf(options))),
    );
    const missing = this._useAppMiddleware(call);
    const where = `${cls.name}.${route.member}`;
    // The call joins the context the main thread opened and handed over: its caller, its ids.
    const mounted = this._mountRoute(
      route,
      call.fullPath,
      cls,
      { joinScope: true },
      where,
      () => undefined,
    );
    const closed =
      mounted.closed ??
      (missing.length === 0
        ? undefined
        : new DeveloperError(
            'leyyo.http.isolated-middleware-missing',
            `The middleware ${missing.join(', ')} of the application cannot run in the worker of ${fqn}`,
            {
              controller: fqn,
              middleware: missing,
              hint: 'An isolated controller answers in a worker, which adds the middleware of the application (pipeline.use) again by FQN; these are not defined in the worker (the module of the controller does not import their package), or their options cannot cross into it. The route stays closed rather than run without them.',
              fix: `Import the packages of ${missing.join(', ')} in the module of the controller, give them options that can be cloned, or leave @Isolated() off.`,
            },
          ));
    const request: HttpRequest = {
      ...call.request,
      files: {},
      ...(isolated.signal === undefined ? {} : { signal: isolated.signal }),
    };
    const answered = await this._answer(
      { ...mounted, uploadStorage: 'memory', closed },
      request,
      undefined,
      call.settings,
    );
    if (answered.stream !== undefined) {
      answered.stream.stop?.();
      return errorReply(
        new DeveloperError(
          'leyyo.http.isolated-stream',
          `${where} answers a stream, which cannot cross from its worker`,
          {
            target: where,
            path: call.fullPath,
            hint: 'An isolated controller answers in a worker that ends after the call; its answer crosses to the main thread whole, so a stream (items, events, the chunks of a file) cannot.',
            fix: 'Answer the items as a list or the file as bytes, or leave @Isolated() off the controller.',
          },
        ),
        { request, filters: mounted.filters },
      );
    }
    return mounted.deprecation === undefined
      ? answered
      : { ...answered, headers: routeDeprecation.add(answered.headers, mounted.deprecation) };
  }

  /**
   * Adds the middleware of the main thread's application in a worker (`pipeline.use`), by FQN.
   * @returns The FQNs of those it could not add: no definition of the FQN in the worker, or options
   * that could not cross.
   */
  private _useAppMiddleware(call: IsolatedRouteCall): string[] {
    const missing = [...call.uncloned];
    for (const m of call.middleware) {
      const def = registry.find(m.fqn);
      if (!(def instanceof MiddlewareDef)) {
        missing.push(m.fqn);
        continue;
      }
      if (!pipeline.middleware.some((given) => given.def === def)) {
        pipeline.use(def as MiddlewareDef<unknown, never>, m.options);
      }
    }
    return missing;
  }

  /**
   * The route of a version ready to answer, its lazy controller loaded first; a load that fails is
   * this call's answer (a hidden 500), and the next call loads again.
   */
  private async _loadOf(
    picked: RouteVersion,
    request: HttpRequest,
  ): Promise<{ readonly mounted: MountedRoute } | { readonly reply: HttpReply }> {
    if (picked.mounted !== undefined) {
      return { mounted: picked.mounted };
    }
    try {
      return { mounted: await picked.load() };
    } catch (e) {
      log.error('a lazy controller could not be loaded', e, {
        route: `${picked.method} ${picked.fullPath}`,
        controller: picked.fqn,
      });
      return { reply: errorReply(e, { request }) };
    }
  }

  /**
   * Answers a call of a route, marked as running for the watch of the event loop (server-526);
   * `refused` fails it before the input is read (a version). One async frame: the watch's start
   * and end are in `_answerRoute` (server-532).
   */
  private _answer(
    mounted: MountedRoute,
    request: HttpRequest,
    refused?: BaseError,
    settings: AnswerSettings = this._settingsOf(),
  ): Promise<HttpReply> {
    return this._answerRoute(mounted, request, refused, settings);
  }

  private async _answerRoute(
    mounted: MountedRoute,
    request: HttpRequest,
    refused: BaseError | undefined,
    settings: AnswerSettings,
  ): Promise<HttpReply> {
    loopWatch.enter(mounted.label);
    try {
      if (mounted.closed !== undefined) {
        const closed = mounted.closed;
        // The client sees a hidden 500; the log names the problem, as the warning at start did.
        const answer = (): Promise<HttpReply> => {
          log.error('a closed route was called', closed, {
            route: `${mounted.route.method} ${mounted.fullPath}`,
          });
          return Promise.resolve(errorReply(closed, { request, filters: mounted.filters }));
        };
        // In a context of its own, as a call: the answer and the log line carry the correlation id
        // of this request, never one the process had before (nvl finding of 2026-12-03).
        const given = correlation.fromHeaders(request.headers);
        return await (given === undefined
          ? asl.run('http', answer)
          : asl.run('http', answer, { correlationId: given }));
      }
      // What the handler sets of its answer; one object a call, no closure (server-532).
      const control = new AnswerControl();
      const headers = control.headers;
      const correlationHeaders: Record<string, string> = {};
      // The call's context, taken once in it (server-560): every piece of work of the answer that
      // reads the context runs through it. One capture instead of a `bind` per callback, about a
      // quarter of the memory and the time; before the call ran, the work runs as it is. The error
      // answer is made in it too (`errorIn`: the filters read the context, `Content-Language` the
      // language the call's middleware set); no closures a call for them (server-532).
      let inScope: ScopeRun = RUN_DIRECT;
      // The writer runs in the call's context too: its helpers read the language and the fields.
      const writer = mounted.writer;
      const write =
        writer === undefined
          ? undefined
          : (body: unknown): ReturnType<typeof writer.write> => inScope(() => writer.write(body));
      const read =
        settings.queryMode === 'nested'
          ? {
              ...request,
              query: (await nestQuery(request.query)) as unknown as HttpRequest['query'],
            }
          : request;
      // The media type of the body picks the input type of an `@InputFor` (common-1987); a route
      // without one reads no Content-Type here (server-532).
      const mediaType =
        mounted.inputsFor.size === 0
          ? undefined
          : httpMediaType.baseOf(request.headers['content-type']);
      const raw = inputOf(
        (mediaType === undefined ? undefined : mounted.inputsFor.get(mediaType)) ?? mounted,
        read,
      );
      // A call that only checks its input (rule-8): the handler never runs.
      const isPrecognition =
        settings.isPrecognitive === true && request.headers['precognition'] === 'true';
      // The content of the files of `@Upload({ types })`, read before the call (`prepare` cannot
      // wait) and refused in it, after the declared values (server-t551).
      // A call without files has nothing to look at: no `await` for it (server-532).
      const contentRefusal =
        refused === undefined && hasFiles(request)
          ? await uploadContent.refusalOf(mounted.sources, request)
          : undefined;
      const result = await mounted.plan.invoke(
        raw,
        (ctx) => {
          inScope = asl.capture();
          // A malformed id is replaced, and said at debug by `correlation` itself (one line).
          const given = correlation.fromHeaders(request.headers);
          if (given !== undefined) {
            asl.setCorrelationId(given);
          }
          correlation.toHeaders(correlationHeaders);
          // The caller's trace context, and the fields another service propagated (W3C baggage)
          // only from a trusted network (`isBaggageTrusted` of the server when set, else
          // `PROPAGATION_TRUSTED_KINDS` of @leyyo/core); otherwise they are held until
          // `@Authenticate` verifies a machine token (`propagation.trustCaller`), and dropped for a
          // user's token or none.
          propagation.fromInbound(request.headers, { trusted: settings.isBaggageTrusted });
          // The time the caller still waits (`Request-Timeout`), the hops it came through (`Via`) and
          // its preferences (`Prefer`); outgoing calls of the handler carry the first two on.
          callDeadline.fromInbound(request.headers);
          viaHeader.fromInbound(request.headers);
          httpPrefer.fromInbound(request.headers);
          httpCall.setAll({ method: request.method, route: mounted.fullPath, path: request.path });
          // The route pattern names the call, its method in front unless it is GET (`PUT /users`).
          callHandler.set(
            'source',
            request.method === 'GET' ? mounted.fullPath : `${request.method} ${mounted.fullPath}`,
          );
          if (request.faas !== undefined) {
            faasCall.setAll(request.faas);
          }
          // The client's abort reaches `ctx.signal` (server-27); `follow` comes with the next
          // @leyyo/core, an older one leaves the signal on the request only.
          if (request.signal !== undefined) {
            (ctx.$leyyo as { follow?: (source: AbortSignal) => void }).follow?.(request.signal);
          }
          // The deadline of the caller ends the call's signal too; a call that came too late fails.
          const deadline = callDeadline.signal;
          if (deadline !== undefined) {
            if (deadline.aborted) {
              throw BaseError.cast(deadline.reason as unknown);
            }
            (ctx.$leyyo as { follow?: (source: AbortSignal) => void }).follow?.(deadline);
          }
          // The request and the answer stay in the handler context, never in the call scope.
          ctx.setLocal(HTTP_REQUEST, request);
          ctx.setLocal(CALL_REQUEST, request);
          ctx.setLocal(HTTP_RESPONSE, control);
          if (mediaType !== undefined) {
            ctx.$leyyo.setInputMediaType(mediaType);
          }
          if (isPrecognition) {
            ctx.$leyyo.validateOnly();
          }
          if (refused !== undefined) {
            throw refused;
          }
          checkMaintenance(mounted, headers);
          checkUploads(mounted.sources, request);
          if (contentRefusal !== undefined) {
            throw contentRefusal;
          }
        },
        readCallAfter,
      );
      // What the handler set, read once the call ended.
      const { status, contentType, cookies } = control;
      Object.assign(headers, correlationHeaders);
      const replyHeaders: Record<string, string | readonly string[]> =
        cookies === undefined ? headers : { ...headers, 'Set-Cookie': [...cookies.values()] };
      if (isPrecognition) {
        // A cache keeps the answer of a check apart from the answer of the call.
        const checked = varyHeader.add({ ...replyHeaders, Precognition: 'true' }, 'Precognition');
        const error = result.ok
          ? undefined
          : precognitionErrorOf(result.error, request.headers['precognition-validate-only']);
        if (error === undefined) {
          return {
            status: 204,
            headers: { ...checked, 'Precognition-Success': 'true' },
            body: undefined,
          };
        }
        const reply = errorIn(inScope, error, request, mounted.filters);
        return { ...reply, headers: withHeaders(checked, reply.headers) };
      }
      if (!result.ok) {
        const reply = errorIn(inScope, result.error, request, mounted.filters);
        return { ...reply, headers: withHeaders(replyHeaders, reply.headers) };
      }
      // A success answer says the locale of the call, unless the handler said another one; a cache
      // keeps an answer per language then (`Vary: Accept-Language`).
      let isLanguageSet = false;
      // Without the array of `Object.keys` (common-1892).
      for (const name in headers) {
        if (name.length === 16 && name.toLowerCase() === 'content-language') {
          isLanguageSet = true;
          break;
        }
      }
      // What the call left in its context (server-532): the locale a middleware set
      // (`callLanguage.set`) and the `return` preference of `Prefer`. The core read it in the
      // call's context when the call ended (`after` of `invoke`), so the answer enters no context
      // for it; `NO_CALL_AFTER` when the call never came that far.
      const after = control.after;
      const locale = isLanguageSet ? undefined : after.locale;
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
          ...errorIn(
            inScope,
            new DeveloperError(
              'leyyo.http.writer-stream',
              `${mounted.route.member} streams its answer, but the route writes it in another form (@Render)`,
              {
                target: mounted.route.member,
                path: mounted.fullPath,
                hint: 'A route whose answer is written in another form (@Render) gets the whole body at once; a stream has none.',
                fix: 'Answer the items as a list, or leave the writer (@Render) out to stream them.',
              },
            ),
            request,
            mounted.filters,
          ),
          headers: replyHeaders,
        };
      }
      const eventStream = mounted.route.eventStream;
      if (eventStream !== undefined && result.stream === undefined) {
        return {
          ...errorIn(
            inScope,
            new DeveloperError(
              'leyyo.http.event-stream-not-iterable',
              `${mounted.route.member} is an @EventStream route but did not return an async iterable`,
              {
                target: mounted.route.member,
                path: mounted.fullPath,
                hint: 'An @EventStream route answers server-sent events, one per item of an async iterable.',
                fix: 'Return an async iterable (an async * method), or leave @EventStream out to answer once.',
              },
            ),
            request,
            mounted.filters,
          ),
          headers: replyHeaders,
        };
      }
      if (
        result.stream !== undefined &&
        eventStream === undefined &&
        contentType !== undefined &&
        !isItemStreamType(contentType)
      ) {
        // A handler with its own media type (a file, a zip, an export) answers its chunks as they
        // come, with its status (200, 206) and headers (Content-Length, Content-Range, ETag).
        const stream = {
          ...byteStream(result.stream, contentType, mounted.route.member),
          runInCall: runnerIn(inScope),
        };
        // A HEAD request (answered by this GET route) never reads the chunks: the provider stops
        // the stream and sends the head alone (`withoutStream`, `pipeStream`).
        const success = status ?? mounted.route.status ?? 200;
        return { status: success, headers: answerHeaders, body: undefined, stream };
      }
      if (result.stream !== undefined) {
        const encoded = encodeStream(
          result.stream,
          // An @EventStream route always answers SSE, whatever the client accepts.
          eventStream === undefined
            ? streamFormatOf(request.headers['accept'], contentType)
            : 'sse',
          eventStream,
          // The error event of an SSE stream, through the filters of the route, in the call's context.
          (thrown: unknown): unknown =>
            inScope(
              () =>
                errorReply(thrown, { request, filters: mounted.filters, isStreamEvent: true }).body,
            ),
        );
        const stream = {
          ...encoded,
          contentType: mediaVersion.of(encoded.contentType, mounted.route.version),
          ...(eventStream?.source === 'push' ? { isPush: true as const } : {}),
          route: mounted.label,
          runInCall: runnerIn(inScope),
        };
        const streamHeaders =
          stream.format === 'sse'
            ? { 'Cache-Control': 'no-cache', ...answerHeaders }
            : answerHeaders;
        return { status: status ?? 200, headers: streamHeaders, body: undefined, stream };
      }
      if (write !== undefined) {
        if (contentType !== undefined) {
          return {
            ...errorIn(
              inScope,
              new DeveloperError(
                'leyyo.http.writer-content-type',
                `${mounted.route.member} sets the content type ${contentType}, but the route writes its answer in another form (@Render)`,
                {
                  target: mounted.route.member,
                  path: mounted.fullPath,
                  contentType,
                  hint: 'A route whose answer is written in another form (@Render) has the content type of that form; setContentType and @Download do not go with it.',
                  fix: 'Leave setContentType and @Download out of the route, or leave @Render out.',
                },
              ),
              request,
              mounted.filters,
            ),
            headers: replyHeaders,
          };
        }
        let written: { readonly body: string | Uint8Array; readonly contentType: string };
        try {
          written = write(result.body);
        } catch (e) {
          const reply = errorIn(inScope, e, request, mounted.filters);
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
      // A handler with its own media type may answer no body: a 304, or a 416 it set itself.
      if (
        contentType !== undefined &&
        body !== undefined &&
        typeof body !== 'string' &&
        !(body instanceof Uint8Array)
      ) {
        return {
          ...errorIn(
            inScope,
            new DeveloperError(
              'leyyo.http.text-body',
              `${mounted.route.member} sets its own content type but returned neither a string nor bytes`,
              {
                target: mounted.route.member,
                path: mounted.fullPath,
                hint: 'A handler that sets its own content type (setContentType, @Download) answers the bytes or the text of that type; an object has no form in it.',
                fix: 'Return a string or bytes (Uint8Array, Buffer), e.g. return Buffer.from(csv); or leave the content type out to answer JSON.',
              },
            ),
            request,
            mounted.filters,
          ),
          headers,
        };
      }
      const given =
        status ??
        mounted.route.status ??
        (body === undefined ? 204 : mounted.route.method === 'POST' ? 201 : 200);
      let finalHeaders: Readonly<Record<string, string | readonly string[]>> = answerHeaders;
      if (request.method === 'GET' && given === 200 && contentType === undefined) {
        // A page of a list links its neighbors (RFC 8288); its `pagination` stays in the body.
        finalHeaders = linkHeader.add(finalHeaders, listLinks.of(request.query, body));
      }
      // `Prefer: return=minimal` drops the JSON body of a change (RFC 7240 4.2): 200 becomes 204,
      // a 201 keeps its Location.
      const isMinimal =
        after.returns === 'minimal' &&
        MINIMAL_METHODS.has(request.method) &&
        body !== undefined &&
        contentType === undefined &&
        (given === 200 || given === 201);
      const isApplied = isMinimal || (after.returns === 'representation' && body !== undefined);
      // The preferences the call applied (`httpPrefer.apply`), with `return` when it was honored.
      const applied =
        inScope === RUN_DIRECT || (!isApplied && !after.hasApplied)
          ? undefined
          : inScope(isApplied ? applyReturn : appliedPrefer);
      const success = isMinimal && given === 200 ? 204 : given;
      const answered = isMinimal ? undefined : body;
      if (applied !== undefined) {
        finalHeaders = varyHeader.add(
          { ...finalHeaders, [httpPrefer.appliedHeader]: applied },
          'Prefer',
        );
      }
      // A JSON answer names the version of its route (from 2); a handler's own type stays as it is.
      if (contentType !== undefined && answered === undefined) {
        return { status: success, headers: finalHeaders, body: answered };
      }
      return contentType === undefined
        ? { status: success, headers: finalHeaders, body: answered, version: mounted.route.version }
        : { status: success, headers: finalHeaders, body: answered, contentType };
    } finally {
      loopWatch.leave(mounted.label);
    }
  }
}

/**
 * The `HTTP_RESPONSE` of a call: what its handler sets of the answer, kept for `_answerRoute`.
 * Its setters are made when they are read, so a call that sets nothing makes none (four closures
 * a call before, each named again by a bundle's `keepNames`: about a tenth of a small request,
 * server-532); a setter taken off the object (`const { setHeader } = response`) still works.
 */
class AnswerControl implements HttpResponseControl {
  readonly headers: Record<string, string> = {};
  status: number | undefined;
  contentType: string | undefined;
  cookies: Map<string, string> | undefined;
  /** What the call left in its context, read when it ended (`readCallAfter`). */
  after: CallAfter = NO_CALL_AFTER;

  get setStatus(): HttpResponseControl['setStatus'] {
    return (value) => {
      this.status = value;
    };
  }

  get setHeader(): HttpResponseControl['setHeader'] {
    return (name, value) => {
      this.headers[name] = value;
    };
  }

  get setContentType(): HttpResponseControl['setContentType'] {
    return (type) => {
      this.contentType = type;
    };
  }

  get setCookie(): HttpResponseControl['setCookie'] {
    return (name, value, options) => {
      (this.cookies ??= new Map()).set(name, stringifySetCookie({ ...options, name, value }));
    };
  }
}

/** Runs work in a call's context; `RUN_DIRECT` before the call ran. */
type ScopeRun = <R>(work: () => R) => R;

/** Runs work as it is: the answer before its call ran. */
const RUN_DIRECT: ScopeRun = (work) => work();

/** The error answer of a call, made in its context. */
function errorIn(
  inScope: ScopeRun,
  thrown: unknown,
  request: HttpRequest,
  filters: MountedRoute['filters'],
): HttpReply {
  return inScope(() => errorReply(thrown, { request, filters }));
}

/** Runs a piece of work of an answer's stream (its failure log) in the call's context. */
function runnerIn(inScope: ScopeRun): (work: () => void) => void {
  return (work) => {
    inScope(work);
  };
}

/** Whether the request carries a file of a form; without building a list of its keys. */
function hasFiles(request: HttpRequest): boolean {
  for (const key in request.files) {
    if (Object.hasOwn(request.files, key)) {
      return true;
    }
  }
  return false;
}

/** What a call left in its context for its answer (`_answerRoute`). */
interface CallAfter {
  /** The locale a middleware set (`callLanguage.set`); `undefined` when none did. */
  readonly locale: string | undefined;
  /** The `return` preference of `Prefer`. */
  readonly returns: string | undefined;
  /** Whether the call applied a preference itself. */
  readonly hasApplied: boolean;
}

const NO_CALL_AFTER: CallAfter = { locale: undefined, returns: undefined, hasApplied: false };

/** Reads `CallAfter` in the call's context; one function for every request, no closure. */
function callAfter(): CallAfter {
  return {
    locale: callLanguage.given === undefined ? undefined : callLanguage.locale,
    returns: httpPrefer.valueOf('return'),
    hasApplied: httpPrefer.applied !== undefined,
  };
}

/**
 * `after` of `invoke`: keeps what the call left in its context on its `AnswerControl`, in that
 * context. One function for every request, no closure; a call refused before `prepare` gave it
 * its control keeps `NO_CALL_AFTER`.
 */
function readCallAfter(ctx: HandlerContext): void {
  const control = ctx.find(HTTP_RESPONSE);
  if (control instanceof AnswerControl) {
    control.after = callAfter();
  }
}

/** Applies the `return` preference and gives the applied ones, in the call's context. */
function applyReturn(): string | undefined {
  httpPrefer.apply('return');
  return httpPrefer.applied;
}

/** The preferences the call applied, in its context. */
function appliedPrefer(): string | undefined {
  return httpPrefer.applied;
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
 * The request with the path parameters named as `picked` names them: the provider route of a
 * method and path is the first version's, and another version may name its parameters otherwise
 * (`/orders/:id`, `/orders/:orderId`); they are matched by position.
 */
function paramsFor(picked: RouteVersion, first: RouteVersion, request: HttpRequest): HttpRequest {
  if (picked === first || picked.fullPath === first.fullPath) {
    return request;
  }
  const params = Object.fromEntries(
    first.params.flatMap((name, index) => {
      const own = picked.params[index];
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
/**
 * The error of a call that only checked its input (`Precognition: true`), for the fields the
 * client asks about (`Precognition-Validate-Only: title,address.city`): of a `ValidationError`
 * only the items of those fields and of what is inside them stay, and none left means the fields
 * are fine (`undefined`). Without the header, and for any other error, the error as it is.
 */
function precognitionErrorOf(error: unknown, only: string | undefined): unknown {
  if (only === undefined || !(error instanceof ValidationError)) {
    return error;
  }
  const paths = only
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '')
    .map((name) => `$.${name}`);
  const kept = error.leaves.filter((item) => {
    const path = item.params['path'];
    return (
      typeof path === 'string' &&
      paths.some((p) => path === p || path.startsWith(`${p}.`) || path.startsWith(`${p}[`))
    );
  });
  return kept.length === 0 ? undefined : ValidationError.of(kept);
}

/** The fields of `sources` that another source than `defaultSource` fills (`InputReading.elsewhere`). */
function elsewhereOf(
  sources: readonly FieldSource[],
  defaultSource: HttpSource,
): ReadonlySet<string> {
  const fields = new Set<string>();
  for (const source of sources) {
    if (source.source !== defaultSource) {
      fields.add(source.field);
    }
  }
  return fields;
}

function inputOf(mounted: InputReading, request: HttpRequest): unknown {
  if (mounted.inputKind === 'request') {
    return request;
  }
  const defaults = mounted.defaultSource === 'body' ? request.body : request.query;
  // A JSON body is read as JSON: "yes" is no boolean and "22" no number in it (common-1725);
  // the fields taken from the path, the query or a header stay lenient.
  const isJson =
    mounted.defaultSource === 'body' &&
    (request.headers['content-type'] ?? '').toLowerCase().includes('json');
  if (mounted.inputKind === 'value') {
    // A type without recorded fields takes the query or the body as it is; an object of them
    // gets the path parameters by name, as a field of a recorded type would. Bytes (a chunk of
    // a tus upload) stay as they came: spreading a `Uint8Array` copies every byte into a key of
    // an object, 1.8 s and hundreds of MiB for 8 MiB (server-525).
    const value =
      isObjectBody(defaults) && mounted.route.params.length > 0
        ? { ...defaults, ...request.params }
        : defaults;
    if (typeof value === 'object' && value !== null) {
      if (isJson) {
        jsonInput.mark(value, Object.keys(request.params));
      }
      markWrite(value, request);
    }
    return value;
  }
  const whole = mounted.sources.find((s) => s.isWhole === true);
  if (whole !== undefined) {
    return wholeBodyInputOf(mounted, request, whole);
  }
  // A body that is not an object (an array, text, a number, a boolean, `null`, bytes) is the
  // input as it is, so the DTO type refuses it with one error at `$` (server-366): never read as
  // `{}`, which would let it pass a DTO whose fields are all optional, or give one error per
  // required field. No body at all (`undefined`) stays an empty object. A query, url-encoded or
  // multipart form is always an object.
  if (defaults !== undefined && !isObjectBody(defaults)) {
    return defaults;
  }
  // A field of another source never takes a value from the default source's object.
  const elsewhere = mounted.elsewhere;
  const own: Record<string, unknown> = isRecord(defaults) ? defaults : {};
  // Every field from the default source: its object is the input as it is, never a copy, so a
  // body of many keys is listed once, by the input pipeline, which refuses it at `$` past
  // `INPUT_MAX_KEYS` (common-1727: a copy of 100,000 keys cost more than the refusal itself).
  if (elsewhere.size === 0) {
    if (isJson) {
      jsonInput.mark(own, elsewhere);
    }
    markWrite(own, request);
    return own;
  }
  const keys = Object.keys(own);
  if (config.isLoaded && keys.length > config.get(InputConfig).maxKeys + elsewhere.size) {
    // Even without the fields of the other sources it has more keys than an input may: the
    // pipeline refuses it at `$` before it reads a field, so it is not copied (common-1727).
    return own;
  }
  const raw: Record<string, unknown> = {};
  for (const key of keys) {
    if (!elsewhere.has(key)) {
      // An own property even for `__proto__`, as `Object.fromEntries` made it.
      Object.defineProperty(raw, key, {
        value: own[key],
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  for (const source of mounted.sources) {
    if (source.source === mounted.defaultSource) {
      continue;
    }
    const value = valueOf(source, request);
    if (value !== undefined) {
      raw[source.field] = value;
    }
  }
  if (isJson) {
    jsonInput.mark(raw, elsewhere);
  }
  markWrite(raw, request);
  return raw;
}

/**
 * The input of a DTO with a whole-body field (`@Body({ whole: true })`, common-1987): the body as
 * that field's value, whatever it is (an array of a JSON Patch, a scalar), and every other field
 * from its own source; nothing of the body is read by name.
 */
function wholeBodyInputOf(
  mounted: InputReading,
  request: HttpRequest,
  whole: FieldSource,
): Record<string, unknown> {
  const raw: Record<string, unknown> = {};
  for (const source of mounted.sources) {
    const value = source === whole ? request.body : valueOf(source, request);
    if (value !== undefined) {
      raw[source.field] = value;
    }
  }
  if ((request.headers['content-type'] ?? '').toLowerCase().includes('json')) {
    // The fields of a text source are read leniently; the body is JSON.
    jsonInput.mark(
      raw,
      mounted.sources.filter((s) => s !== whole).map((s) => s.field),
    );
  }
  markWrite(raw, request);
  return raw;
}

/**
 * Marks what the input of a call writes, by its method (common-1726): a `POST` creates, a `PUT`
 * or a `PATCH` changes. The handler's input pipeline then checks the write rules of its DTO's
 * fields (`@CanSet`, `@CanUpdate`, `@CanClear` of `@leyyo/security`) before the handler runs.
 */
function markWrite(raw: object, request: HttpRequest): void {
  const method = request.method.toUpperCase();
  if (method === 'POST') {
    inputWriteMarks.mark(raw, 'create');
  } else if (method === 'PUT' || method === 'PATCH') {
    inputWriteMarks.mark(raw, 'change');
  }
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
/** The methods whose answer `Prefer: return=minimal` leaves without a body. */
const MINIMAL_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function checkMaintenance(mounted: MountedRoute, headers: Record<string, string>): void {
  // No command holds a route: nothing to ask, and no object to ask with (prd.11, server-532).
  if (httpMaintenance.commands.length === 0) {
    return;
  }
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

/** The count, size and media type limits of the upload fields. */
function checkUploads(sources: readonly FieldSource[], request: HttpRequest): void {
  for (const source of sources) {
    if (source.source !== 'upload') {
      continue;
    }
    const files = request.files[source.key] ?? ([] as readonly HttpFile[]);
    if (source.maxCount !== undefined && files.length > source.maxCount) {
      throw new UploadCountError({ field: source.field, maxCount: source.maxCount });
    }
    for (const file of files) {
      if (source.maxSizeBytes !== undefined && file.size > source.maxSizeBytes) {
        throw new UploadTooLargeError({ field: source.field, maxSizeBytes: source.maxSizeBytes });
      }
      if (source.types !== undefined && !source.types.includes(file.type)) {
        throw new UploadTypeError({ field: source.field, types: source.types.join(', ') });
      }
    }
  }
}

const httpServerImpl = new HttpServerImpl();
/** The HTTP side of the process. */
export const httpServer: HttpServer = httpServerImpl;

// The routes in the application's graph (common-151): each served by its controller's node, or by
// the entry of a lazy controller not loaded yet; an added route stands alone.
appGraph.contribute((builder) => {
  const served = new Set<string>();
  for (const route of httpServerImpl.controllerRoutes) {
    const label = `${route.method} ${route.path}`;
    served.add(label);
    const from = builder.node('route', label);
    const to =
      route.owner !== undefined
        ? builder.keyNode(route.owner)
        : route.fqn === undefined
          ? undefined
          : builder.node('entry', route.fqn);
    if (to !== undefined) {
      builder.edge({ from, to, kind: 'serves', member: route.member });
    }
  }
  for (const route of httpServerImpl.routes) {
    const label = `${route.method} ${route.path}`;
    if (!served.has(label)) {
      builder.node('route', label);
    }
  }
});

// The worker of an isolated controller imports this package with the class (its `@Controller`),
// so the invoker that answers its routes is there.
isolated.$leyyo.defineInvoker(ROUTE_INVOKER, (cls, key, args) =>
  httpServerImpl.answerIsolated(cls, key, args[0] as IsolatedRouteCall),
);

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.http-server.server', async () => {
  await httpServer.close();
  httpServer.$testReset();
});

/**
 * Puts the HTTP server into the lifecycle: routes are mounted when the application gets ready, the
 * server listens once the start checks passed (`@OnServe`, common-1759), so no request arrives at
 * an application whose start still fails; it closes when the application drains. From the end of
 * its mount until it stops, a server attached to the area is refused in its `attach()`
 * (`leyyo.http.late-server`, record-39): it would have no route and would never listen.
 */
@Injectable()
export class HttpServerHost {
  private _needsClose = false;
  /** Refuses a server attached after the mount (record-39); the same function, to end its watch. */
  private readonly _refuse = (server: HttpServerProvider): void => {
    throw httpServerAttachWatch.late(server, 'HttpServerHost');
  };

  /**
   * Mounts the routes of the application this host runs in (its container and the controllers
   * among its classes, not every controller of the process). In the worker of an isolated
   * controller it does nothing: the worker answers one call of the main thread's server and serves
   * no port.
   */
  @OnReady()
  start(): void {
    if (isolated.isWorker) {
      return;
    }
    this._needsClose = httpServer.mount({ container: containerOf(this) }) !== undefined;
    // From here a server would get no route and would never listen: its attach is refused.
    httpServerAttachWatch.watch(this._refuse);
  }

  /** Opens the port, after the verify hooks and the start checks; nothing in a worker. */
  @OnServe()
  async listen(): Promise<void> {
    if (isolated.isWorker) {
      return;
    }
    await httpServer.listen();
  }

  /**
   * Closes the HTTP server within the hook's time limit: the drain waits for the running requests
   * at most `drainTimeoutMs`, cut short so it never runs past the limit and fails the hook.
   */
  @OnDrain()
  async stop(call: HookCall): Promise<void> {
    httpServerAttachWatch.unwatch(this._refuse);
    if (!this._needsClose) {
      return;
    }
    this._needsClose = false;
    await httpServer.close({ timeoutMs: call.timeoutMs });
  }

  /** Releases a mounted server when startup rolls back and the drain stage is skipped. */
  @OnShutdown()
  async rollback(call: HookCall): Promise<void> {
    await this.stop(call);
  }
}
