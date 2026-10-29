import type { BaseError } from '@leyyo/core';
import {
  builtin,
  defineEndpoint,
  DeveloperError,
  findByFqn,
  Input,
  Output,
  registry,
  toNode,
  type AnyClass,
  type DecoratorDef,
  type TypeInput,
  type TypeNode,
} from '@leyyo/core';

/** HTTP methods a route can have. */
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Contexts the contract serves: the server (`http`) and the client (`http-client`). */
export const HTTP_CONTEXTS: readonly string[] = Object.freeze(['http', 'http-client']);

/** Options of a route decorator as stored. */
export interface RouteOptions {
  readonly method: HttpMethod;
  /** Below the base path of the class: `'/:orderId'`; `''` for the base path itself. */
  readonly path: string;
}

const PATH = /^(\/[A-Za-z0-9._~:-]+)*\/?$/;

function checkPath(path: string, decorator: string): void {
  if (path !== '' && !PATH.test(path)) {
    throw new DeveloperError(
      'leyyo.http.invalid-path',
      `@${decorator} needs a path such as '/orders/:orderId', not '${path}'`,
      { decorator, path },
    );
  }
}

const apiDef = builtin('leyyo.http.HttpApi', () =>
  registry.define<string>({
    fqn: 'leyyo.http.HttpApi',
    targets: ['class'],
    contexts: HTTP_CONTEXTS,
    tags: ['http'],
    validate: (path) => {
      checkPath(path, 'HttpApi');
    },
  }),
);

/**
 * The base path of an HTTP contract, shared by the server (which extends it) and the client:
 * `@HttpApi('/orders') class OrderApi { ... }`.
 */
export const HttpApi = apiDef.factory((path: string) => apiDef.decorate(path));

const routeDef = builtin('leyyo.http.Route', () =>
  defineEndpoint<RouteOptions>({
    fqn: 'leyyo.http.Route',
    context: HTTP_CONTEXTS,
    repeat: 'multiple',
    validate: (options) => {
      checkPath(options.path, options.method);
    },
  }),
);

function methodDef(method: HttpMethod, name: string): DecoratorDef<RouteOptions> {
  return builtin(`leyyo.http.${name}`, () =>
    routeDef.alias({ fqn: `leyyo.http.${name}`, defaults: { method } }),
  );
}

const getDef = methodDef('GET', 'Get');
const postDef = methodDef('POST', 'Post');
const putDef = methodDef('PUT', 'Put');
const patchDef = methodDef('PATCH', 'Patch');
const deleteDef = methodDef('DELETE', 'Delete');

/** A `GET` route; its input comes from the path and the query by default. */
export const Get = getDef.factory((path = '') => getDef.decorate({ method: 'GET', path }));
/** A `POST` route; its input comes from the path and the body by default; 201 when it succeeds. */
export const Post = postDef.factory((path = '') => postDef.decorate({ method: 'POST', path }));
/** A `PUT` route; its input comes from the path and the body by default. */
export const Put = putDef.factory((path = '') => putDef.decorate({ method: 'PUT', path }));
/** A `PATCH` route; its input comes from the path and the body by default. */
export const Patch = patchDef.factory((path = '') => patchDef.decorate({ method: 'PATCH', path }));
/** A `DELETE` route; its input comes from the path and the query by default. */
export const Delete = deleteDef.factory((path = '') =>
  deleteDef.decorate({ method: 'DELETE', path }),
);

const statusDef = builtin('leyyo.http.Status', () =>
  registry.define<number>({
    fqn: 'leyyo.http.Status',
    targets: ['method'],
    contexts: HTTP_CONTEXTS,
    tags: ['http'],
    validate: (status) => {
      if (!Number.isInteger(status) || status < 200 || status > 399) {
        throw new DeveloperError(
          'leyyo.http.invalid-status',
          `@Status takes a success status (200-399), not ${String(status)}`,
          { status },
        );
      }
    },
  }),
);

/** The status of a successful call when it is not the default (201 for POST, 204 when empty, 200). */
export const Status = statusDef.factory((status: number) => statusDef.decorate(status));

/** A class of errors a route can answer with. */
export type ErrorClass = abstract new (...args: never[]) => BaseError;

const throwsDef = builtin('leyyo.http.Throws', () =>
  registry.define<readonly ErrorClass[]>({
    fqn: 'leyyo.http.Throws',
    targets: ['method'],
    repeat: 'multiple',
    contexts: HTTP_CONTEXTS,
    tags: ['http'],
  }),
);

/**
 * Errors the route can answer with: the API document lists them with their params, and the
 * client turns the answers back into these classes.
 */
export const Throws = throwsDef.factory((...errors: ErrorClass[]) => throwsDef.decorate(errors));

/**
 * The body of a contract method: the server overrides it, the client never calls it. It takes
 * the method's arguments, so they count as used: `one(input: OrderIdDto): Promise<OrderDto> {
 * return contract(input); }`
 * @throws {DeveloperError} `leyyo.http.not-implemented` when it runs.
 */
export function contract(...input: readonly unknown[]): never {
  throw new DeveloperError(
    'leyyo.http.not-implemented',
    'A contract method was called; the server must override it',
    { args: input.length },
  );
}

/** One route of a class, as the server, the client and the API document see it. */
export interface HttpRoute {
  readonly member: string;
  readonly method: HttpMethod;
  /** The full path below the context path: the class's base path and the route's path. */
  readonly path: string;
  /** Names of the path parameters, in order: `/orders/:orderId` → `['orderId']`. */
  readonly params: readonly string[];
  /** `@Status`, if given. */
  readonly status: number | undefined;
  readonly input: TypeNode | undefined;
  /** The DTO class of the input (the base class of a generic one), whose fields have sources. */
  readonly inputClass: AnyClass | undefined;
  readonly output: TypeNode | undefined;
  readonly throws: readonly ErrorClass[];
}

/** The class of a type input: the class itself, or the class named by its FQN. */
function classOf(type: TypeInput | undefined): AnyClass | undefined {
  if (typeof type === 'function') {
    return type;
  }
  const node = type === undefined ? undefined : toNode(type);
  const target = node?.kind === 'ref' ? findByFqn(node.name) : undefined;
  return typeof target === 'function' ? (target as AnyClass) : undefined;
}

/** Joins path parts: `('/orders', '/:id')` → `/orders/:id`, empty parts left out, `/` alone kept. */
export function joinPath(...parts: readonly string[]): string {
  const joined = parts
    .flatMap((part) => part.split('/'))
    .filter((segment) => segment !== '')
    .join('/');
  return `/${joined}`;
}

/**
 * The routes of an HTTP contract or controller class, in written order; `basePath` is used when
 * the class has no `@HttpApi` (e.g. the path of `@Controller`).
 */
export function routesOf(cls: AnyClass, basePath = ''): readonly HttpRoute[] {
  const entries = registry.decoratorsOf(cls);
  const base = (entries.find((e) => e.def.isA(apiDef))?.options as string | undefined) ?? basePath;
  const typeOf = (member: string, io: typeof Input | typeof Output): TypeInput | undefined => {
    const [entry] = registry.decoratorsOf(cls, { def: registry.get(io), member });
    return (entry?.options as { readonly type: TypeInput } | undefined)?.type;
  };
  const nodeOf = (type: TypeInput | undefined): TypeNode | undefined =>
    type === undefined ? undefined : toNode(type);
  // TC39 applies the decorators of one member bottom-up; members come in written order.
  const routeEntries = entries.flatMap((e) =>
    e.member !== undefined && e.def.isA(routeDef)
      ? [{ member: e.member, options: e.options as RouteOptions }]
      : [],
  );
  const members = [...new Set(routeEntries.map((e) => e.member))];
  return members
    .flatMap((member) => routeEntries.filter((e) => e.member === member).reverse())
    .map(({ member, options }) => {
      const input = typeOf(member, Input);
      const path = joinPath(base, options.path);
      return {
        member,
        method: options.method,
        path,
        params: path
          .split('/')
          .filter((s) => s.startsWith(':'))
          .map((s) => s.slice(1)),
        status: entries.find((x) => x.member === member && x.def.isA(statusDef))?.options as
          number | undefined,
        input: nodeOf(input),
        inputClass: classOf(input),
        output: nodeOf(typeOf(member, Output)),
        throws: entries
          .filter((x) => x.member === member && x.def.isA(throwsDef))
          .flatMap((x) => x.options as readonly ErrorClass[]),
      };
    });
}
