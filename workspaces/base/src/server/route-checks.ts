import {
  type AnyClass,
  config,
  deployment,
  DeveloperError,
  developerWarnings,
  ENTITY_TAG,
  type Environment,
  type ErrorParams,
  findByFqn,
  type HandlerPlan,
  registry,
  settings,
  suppressions,
  type TypeNode,
  WarningSettings,
  type WarningTarget,
} from '@leyyo/core';
import type { FieldSource, HttpRoute } from '@leyyo/common-http';
import { ServerConfig } from '../config/server.config.ts';

/** A problem of a route found while the route table is built. */
interface RouteProblem {
  /**
   * The dot-case key of its developer warning, e.g. `leyyo.server.route.param.unread`; a literal
   * where the problem is made, like `code`, `message` and the `hint` and `fix` of `params`.
   */
  readonly key: string;
  /** The code of the developer error (500) a closed route answers with. */
  readonly code: string;
  /** What happened, with the application's own names. */
  readonly message: string;
  /** The data of the case, with `hint` (why) and `fix` (how). */
  readonly params: ErrorParams;
}

/** What `routeChecks.problemsOf` looks at: a controller's route as it is mounted. */
interface CheckedRoute {
  readonly route: HttpRoute;
  /** The full path, context path included. */
  readonly fullPath: string;
  /** `Class.member` of the handler. */
  readonly where: string;
  /** The source of every field of the input; `undefined` when they could not be worked out. */
  readonly sources: readonly FieldSource[] | undefined;
  /**
   * The name of the input type whose fields have sources (a DTO class, or a recorded interface);
   * `undefined` for an input without fields.
   */
  readonly inputName?: string;
  /** The error of `sourcesOf`: a `@Path` field whose `:param` the path lacks. */
  readonly sourceError?: DeveloperError;
}

/** The environments where a route without security is closed; elsewhere it is a warning. */
const CLOSING_ENVIRONMENTS: readonly Environment[] = ['production', 'staging'];

/** Methods whose requests carry no body: `fetch` sends none with `GET` and `HEAD`, proxies drop it. */
const BODYLESS_METHODS: readonly string[] = ['GET', 'HEAD', 'DELETE'];

/** The tags of the security that knows the caller but does not decide who may call the route. */
const UNDECIDING_TAGS: ReadonlySet<string> = new Set([
  'authenticates',
  'loads-grants',
  'checks-token',
]);

/**
 * The checks of a route that run once, as the route table is built (todo [21]-[23] of
 * server-mono): nothing is added to a call. A problem never stops the application: it is a
 * `DeveloperWarning` (`leyyo.server.route.*`), also written to `.TODO.md` on a developer machine,
 * and the route it is about is closed: it answers every call with a developer error (500)
 * explaining the problem, the other routes run as usual. `@Suppress(key, reason)` on the
 * controller or the handler, or `suppress` of `WarningSettings`, silences a warning and keeps its
 * route open.
 */
export interface RouteChecks {
  /**
   * The problems of a route that cannot work (todo [22]): a `@Path` field without its `:param`
   * (`leyyo.server.route.param.unknown`), a `:param` no field reads
   * (`leyyo.server.route.param.unread`), one parameter name twice
   * (`leyyo.server.route.param.repeated`), body fields of a `GET` or `DELETE`
   * (`leyyo.server.route.body.unsent`), a 204 with an answer type
   * (`leyyo.server.route.output.dropped`).
   */
  problemsOf(checked: CheckedRoute): RouteProblem[];
  /**
   * The advice of a route (server-24): warned of, the route running as usual. A part of the path
   * with a capital letter or `_` (`nam.6`: lowercase kebab-case; `/getUsers`, `/user_profile`), a
   * part written twice in a row (`/api/api/...`), a `GET` that answers a plain array instead of
   * `{ items, pagination }` (`pag.3.1`), and an answer type that is an entity or holds one
   * (`leyyo.server.route.output.entity`: a class whose decorators carry `ENTITY_TAG` of
   * `@leyyo/core`, as `@Entity` of `@leyyo/entity` does), where every field of the record would
   * go out, internal ones too.
   */
  adviceOf(checked: CheckedRoute): RouteProblem[];
  /**
   * The advice of two routes whose paths differ only in the case of their letters
   * (`/Users` and `/users`): a client or a proxy that lowers the case reaches the other.
   */
  caseTwinOf(first: ConflictingRoute, second: ConflictingRoute): RouteProblem;
  /**
   * The problem of a route with neither security nor `@Public` (todo [23],
   * `leyyo.server.route.unsecured`): no middleware of its chain (the app's, the class's, the
   * method's) carries the `security` tag, and no decorator tagged `opens-security` (`@Public` of
   * `@leyyo/security`) stands on the method or the class. A controller of
   * `ControllerOptions.hasOwnSecurity` is never asked about.
   * @param checked - The route.
   * @param cls - Its controller.
   * @param plan - The compiled handler, whose middleware is the chain of the route.
   */
  securityProblemOf(
    checked: CheckedRoute,
    cls: AnyClass,
    plan: Pick<HandlerPlan, 'middleware'>,
  ): RouteProblem | undefined;
  /**
   * The advice of a route that says nothing of who may call it in an application that loads the
   * grants of every caller (security-388, `leyyo.server.route.unruled`): its only security is
   * the app's, which authenticates (`authenticates`), loads the grants (`loads-grants`) and checks
   * the token (`checks-token`), so every signed-in caller reaches it, whatever the role. Told of,
   * the route running as usual. A rule of the route or its class says it, also `@Authenticate()`
   * there: open to every signed-in caller on purpose; a rule for the app that decides says it for
   * every route.
   * @param checked - The route.
   * @param plan - The compiled handler, whose middleware is the chain of the route.
   */
  anyCallerAdviceOf(
    checked: CheckedRoute,
    plan: Pick<HandlerPlan, 'middleware'>,
  ): RouteProblem | undefined;
  /**
   * The problem of two routes that no order resolves (todo [21]): the same route twice
   * (`leyyo.server.route.duplicate`), or one method and one shape with other parameter names
   * (`leyyo.server.route.ambiguous`); the second is the one no request reaches.
   * @param first - The route that answers: its method and full path, and what added it.
   * @param second - The route no request reaches.
   */
  conflictOf(first: ConflictingRoute, second: ConflictingRoute): RouteProblem;
  /**
   * The problem of a route of `@Signed({ once: true })` whose store of signed links may not run:
   * `refusalOf` (asked only for such a route) answers the refusal of a memory store outside
   * development and test without a reason (`signedLinks.refusalOfMain`). It could not keep a mark
   * across pods and restarts, so it is closed rather than letting a link work twice; `undefined`
   * otherwise.
   */
  signedLinkProblemOf(
    checked: CheckedRoute,
    plan: Pick<HandlerPlan, 'middleware'>,
    refusalOf: () => DeveloperError | undefined,
  ): RouteProblem | undefined;
  /**
   * Warns of a problem (`developerWarnings`, about `target` so `@Suppress` reaches it) and writes
   * it to `.TODO.md` on a developer machine.
   * The key, the code, the message, the hint and the fix are passed through as they are: each is
   * written as a literal in the problem object of `problemsOf`, `securityProblemOf` or
   * `conflictOf`, where leyyo/site's catalog of developer errors reads them (`key` as the warning,
   * `code` as the error of the same mistake). A new problem is written the same way, never with a
   * key built at run time.
   * The warning is the one entry of `.TODO.md` for the mistake (it names the error in `error`);
   * the error itself is made only for a route that is closed with it (`isClosing`), as making it
   * takes a stack: a warning per route of a large application cost a third of its start
   * (server-533), and `.TODO.md` had each mistake twice (common-1869). `isClosing` (default
   * `true`) says whether the route is closed with the error. `place` is shared by the reports of
   * one mount: the first warning finds its `where` in the stack and the others take it, so a mount
   * reads one stack, not one per route (server-533).
   * @returns The developer error the route is closed with; `undefined` when the warning is
   * silenced (`@Suppress`, `WarningSettings`) and the route stays open, or without `isClosing`.
   */
  report(
    problem: RouteProblem,
    target: WarningTarget | undefined,
    isClosing?: boolean,
    place?: ReportPlace,
  ): DeveloperError | undefined;
  /**
   * Whether a route without security is closed: in production and staging
   * (`deployment.environment` of leyyo/core, `production` until `DEPLOY_ENV` or `NODE_ENV` states
   * it) unless `SERVER_SHOULD_CLOSE_UNSECURED_ROUTES=false`; in a stated development or test
   * environment and before the config is loaded, it is a warning only.
   */
  readonly shouldCloseUnsecured: boolean;
}

/** The `where` of the reports of one mount, found by the first of them. */
export interface ReportPlace {
  where?: string;
}

/** One side of two routes that no order resolves. */
export interface ConflictingRoute {
  readonly method: string;
  /** The full path, context path included. */
  readonly path: string;
  /** The version of the route (`@Version`); none for a route added with `addRoute`. */
  readonly version?: number;
  /** What added it: `Class.member`, or `httpServer.addRoute`. */
  readonly where: string;
}

class RouteChecksImpl implements RouteChecks {
  problemsOf(checked: CheckedRoute): RouteProblem[] {
    const problems: RouteProblem[] = [];
    const { route, fullPath, where, sources, sourceError, inputName } = checked;
    const shown = `${route.method} ${fullPath}`;
    if (sourceError !== undefined) {
      const field = String(sourceError.params['field']);
      problems.push({
        key: 'leyyo.server.route.param.unknown',
        code: 'leyyo.http.unknown-path-param',
        message: `${where} reads the path parameter ${field}, but ${shown} has no :${field}`,
        params: {
          route: shown,
          field,
          target: where,
          hint: 'A @Path field is read from a parameter of the route path with the same name; this path has none, so the value would always be undefined.',
          fix: `Add :${field} to the path of ${where}, or move the field to the query or the body (@Query, @Body).`,
        },
      });
    }
    const partial = route.partialParams;
    if (partial.length > 0) {
      problems.push({
        key: 'leyyo.server.route.param.partial',
        code: 'leyyo.http.partial-path-param',
        message: `${shown} of ${where} has a path parameter that is not a whole part of the path: ${partial.join(', ')}`,
        params: {
          route: shown,
          parts: partial,
          target: where,
          hint: 'A :param is a whole part of the path with a name of letters, digits and _. Providers read :name.ext or :from-:to otherwise (one parameter name.ext on the own router, name and a fixed .ext on Express and Fastify), so the route would answer differently on each.',
          fix: `Make the parameter a part of its own (/files/:fileName, the extension in the value), or name it with letters and digits only.`,
        },
      });
    }
    const repeated = route.params.filter((name, index) => route.params.indexOf(name) !== index);
    if (repeated.length > 0) {
      problems.push({
        key: 'leyyo.server.route.param.repeated',
        code: 'leyyo.http.repeated-path-param',
        message: `${shown} of ${where} names the path parameter ${repeated.join(', ')} twice`,
        params: {
          route: shown,
          params: [...new Set(repeated)],
          target: where,
          hint: 'A path parameter has one value; with one name twice, one of the two parts of the path is lost.',
          fix: `Give every :param of the path its own name, e.g. /users/:userId/orders/:orderId.`,
        },
      });
    }
    if (inputName !== undefined && sources !== undefined) {
      const read = new Set(sources.filter((s) => s.source === 'path').map((s) => s.key));
      const unread = [...new Set(route.params)].filter((name) => !read.has(name));
      if (unread.length > 0) {
        problems.push({
          key: 'leyyo.server.route.param.unread',
          code: 'leyyo.http.unread-path-param',
          message: `${shown} of ${where} has :${unread.join(', :')}, but no field of ${inputName} reads it`,
          params: {
            route: shown,
            params: unread,
            target: where,
            hint: 'A :param of the path is read by the input field of the same name; without one the value of that part of the path is lost (a field such as id for :categoryId stays undefined).',
            fix: `Name a field of ${inputName} after it (${unread.map((n) => n).join(', ')}), or rename the :param after the field.`,
          },
        });
      }
      const bodyFields = BODYLESS_METHODS.includes(route.method)
        ? sources.filter((s) => s.source === 'body' || s.source === 'upload').map((s) => s.field)
        : [];
      if (bodyFields.length > 0) {
        problems.push({
          key: 'leyyo.server.route.body.unsent',
          code: 'leyyo.http.body-not-sent',
          message: `${shown} of ${where} reads ${bodyFields.join(', ')} from the body, which a ${route.method} does not carry`,
          params: {
            route: shown,
            fields: bodyFields,
            target: where,
            hint: `fetch sends no body with GET, and proxies drop the body of a ${route.method}; the fields would never come.`,
            fix: `Read the fields from the query or the path (@Query, @Path), or make the route a POST (POST .../filter for a search).`,
          },
        });
      }
    }
    if (route.status === 204 && route.output !== undefined && !this._isNothing(route.output)) {
      problems.push({
        key: 'leyyo.server.route.output.dropped',
        code: 'leyyo.http.no-content-output',
        message: `${shown} of ${where} answers 204 with an answer type`,
        params: {
          route: shown,
          target: where,
          hint: 'A 204 answer has no body, so the value the handler returns would be lost.',
          fix: `Declare that ${where} returns nothing (@Output('undefined')), or answer 200 (leave @Status(204) out).`,
        },
      });
    }
    return problems;
  }

  adviceOf(checked: CheckedRoute): RouteProblem[] {
    const { route, fullPath, where } = checked;
    const shown = `${route.method} ${fullPath}`;
    const parts = fullPath.split('/').filter((p) => p !== '' && !/^[:*{]/.test(p));
    const advice: RouteProblem[] = [];
    const cased = parts.filter((p) => /[A-Z_]/.test(p));
    if (cased.length > 0) {
      const kebab = cased.map((p) =>
        p
          .replace(/_/g, '-')
          .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
          .toLowerCase(),
      );
      advice.push({
        key: 'leyyo.server.route.path.case',
        code: 'leyyo.http.path-case',
        message: `${shown} of ${where} has parts that are not lowercase kebab-case: ${cased.join(', ')}`,
        params: {
          route: shown,
          parts: cased,
          target: where,
          hint: 'Paths are lowercase kebab-case: a plural resource, then sub-resources or an action (/users/:userId/reset-password); a verb in camel case (/getUsers) repeats the method of HTTP, and most servers compare paths by case.',
          fix: `Rename the parts: ${kebab.join(', ')}.`,
        },
      });
    }
    const twice = [...new Set(parts.filter((p, index) => index > 0 && parts[index - 1] === p))];
    if (twice.length > 0) {
      advice.push({
        key: 'leyyo.server.route.path.repeated',
        code: 'leyyo.http.path-repeated',
        message: `${shown} of ${where} writes ${twice.join(', ')} twice in a row`,
        params: {
          route: shown,
          parts: twice,
          target: where,
          hint: 'A part twice in a row (/api/api/orders) is mostly a prefix given twice: by the context path and the controller, or by the controller and the route.',
          fix: 'Give the prefix once: in the context path of the server, the path of the controller or the route.',
        },
      });
    }
    if (route.method === 'GET' && route.output?.kind === 'array') {
      advice.push({
        key: 'leyyo.server.route.output.list',
        code: 'leyyo.http.plain-list',
        message: `${shown} of ${where} answers a plain array`,
        params: {
          route: shown,
          target: where,
          hint: 'A list answers { items, pagination } (HttpList of @leyyo/common-http), never a plain array: the client learns how the list was cut (limit, offset, total), and fields can be added later without breaking it.',
          fix: `Answer HttpList.type(ItemDto) from ${where}, with limit and offset in the query.`,
        },
      });
    }
    const entities = route.output === undefined ? [] : this._entitiesOf(route.output, new Set());
    if (entities.length > 0) {
      advice.push({
        key: 'leyyo.server.route.output.entity',
        code: 'leyyo.http.entity-output',
        message: `${shown} of ${where} answers the entity ${entities.join(', ')}`,
        params: {
          route: shown,
          entities,
          target: where,
          hint: 'An entity is the stored record: every field of it goes out, internal ones too (a password hash, a tenant, a flag of the back office), and a field added to the record later goes out unnoticed. An answer type (a DTO) names what the client sees.',
          fix: `Answer a DTO of the fields the client needs from ${where} (@Output(BikeView)), made from the entity (PickType, OmitType) or the view of the entity's routes.`,
        },
      });
    }
    return advice;
  }

  /**
   * The names of the entities an answer type is or holds: a class named by a `ref` whose
   * decorators carry `ENTITY_TAG`, also as an item of an array, a tuple, a union or an
   * intersection, or a type argument (`HttpList<Bike>`). Each name once, in the order met.
   */
  private _entitiesOf(node: TypeNode, seen: Set<string>): string[] {
    switch (node.kind) {
      case 'ref': {
        const own: string[] = [];
        if (!seen.has(node.name)) {
          seen.add(node.name);
          const target = findByFqn(node.name);
          if (
            typeof target === 'function' &&
            registry
              .decoratorsOf(target as AnyClass, { tags: [ENTITY_TAG] })
              .some((e) => e.member === undefined)
          ) {
            own.push(node.name);
          }
        }
        return [...own, ...node.args.flatMap((a) => this._entitiesOf(a, seen))];
      }
      case 'array':
        return this._entitiesOf(node.item, seen);
      case 'tuple':
      case 'union':
      case 'intersection':
        return node.items.flatMap((i) => this._entitiesOf(i, seen));
      case 'literal':
        return [];
    }
  }

  caseTwinOf(first: ConflictingRoute, second: ConflictingRoute): RouteProblem {
    const shown = `${second.method} ${second.path}`;
    return {
      key: 'leyyo.server.route.path.twin',
      code: 'leyyo.http.path-case-twin',
      message: `${shown} of ${second.where} differs from ${first.method} ${first.path} of ${first.where} only in case`,
      params: {
        route: shown,
        other: `${first.method} ${first.path}`,
        target: second.where,
        otherTarget: first.where,
        hint: 'Two paths that differ only in the case of their letters reach each other on a server that compares paths without case, and through clients or proxies that lower it.',
        fix: 'Give the two routes paths that differ in more than case, both lowercase kebab-case.',
      },
    };
  }

  securityProblemOf(
    checked: CheckedRoute,
    cls: AnyClass,
    plan: Pick<HandlerPlan, 'middleware'>,
  ): RouteProblem | undefined {
    if (plan.middleware.some((m) => m.def.tags.includes('security'))) {
      return undefined;
    }
    const member = checked.route.member;
    const opens = registry.decoratorsOf(cls, { tags: ['opens-security'] });
    if (opens.some((e) => e.member === undefined || e.member === member)) {
      return undefined;
    }
    const shown = `${checked.route.method} ${checked.fullPath}`;
    return {
      key: 'leyyo.server.route.unsecured',
      code: 'leyyo.http.unsecured-route',
      message: `${shown} of ${checked.where} has neither security nor @Public`,
      params: {
        route: shown,
        target: checked.where,
        hint: 'Every route says who may call it: a security middleware (@Authenticate, a permission rule, an app-wide one) or @Public for a route open to everyone. In production and staging, and while DEPLOY_ENV (or NODE_ENV) states no environment, a route that says nothing is closed (answered as a developer error, 500) unless SERVER_SHOULD_CLOSE_UNSECURED_ROUTES=false.',
        fix: `Put a security decorator of @leyyo/security on ${checked.where} or its class, or one for the whole app (pipeline.use(registry.get(Authenticate)), the usual default), or @Public() when the route is open on purpose.`,
      },
    };
  }

  anyCallerAdviceOf(
    checked: CheckedRoute,
    plan: Pick<HandlerPlan, 'middleware'>,
  ): RouteProblem | undefined {
    const security = plan.middleware.filter((m) => m.def.tags.includes('security'));
    const isUndecided = security.every(
      (m) => m.scope === 'app' && m.def.tags.some((tag) => UNDECIDING_TAGS.has(tag)),
    );
    if (!isUndecided || !security.some((m) => m.def.tags.includes('loads-grants'))) {
      return undefined;
    }
    const shown = `${checked.route.method} ${checked.fullPath}`;
    return {
      key: 'leyyo.server.route.unruled',
      code: 'leyyo.http.unruled-route',
      message: `${shown} of ${checked.where} states no role or permission: every signed-in caller may call it`,
      params: {
        route: shown,
        target: checked.where,
        hint: 'The application authenticates every route and loads the grants of the caller, but nothing on this route asks for one, so a new route is open to every signed-in caller until somebody thinks of a rule.',
        fix: `Put the rule on ${checked.where} or its class (@HasRole('admin'), @HasPermission('orders.edit')); when every signed-in caller may call it on purpose, say so with @Authenticate() there.`,
      },
    };
  }

  signedLinkProblemOf(
    checked: CheckedRoute,
    plan: Pick<HandlerPlan, 'middleware'>,
    refusalOf: () => DeveloperError | undefined,
  ): RouteProblem | undefined {
    const isOnce = plan.middleware.some(
      (m) =>
        m.def.fqn === 'leyyo.http.Signed' &&
        (m.options as { once?: boolean } | undefined)?.once === true,
    );
    const refusal = isOnce ? refusalOf() : undefined;
    if (refusal === undefined) {
      return undefined;
    }
    const shown = `${checked.route.method} ${checked.fullPath}`;
    return {
      key: 'leyyo.server.route.signed.memory',
      code: refusal.code,
      message: `${shown} of ${checked.where} takes links made for one use, but its store of signed links may not keep them in memory here`,
      params: {
        ...refusal.params,
        route: shown,
        target: checked.where,
      },
    };
  }

  conflictOf(first: ConflictingRoute, second: ConflictingRoute): RouteProblem {
    const named = (r: ConflictingRoute): string =>
      r.version === undefined || r.version === 1 ? '' : ` (version ${String(r.version)})`;
    const isSame = first.path === second.path;
    const route = `${second.method} ${second.path}`;
    return isSame
      ? {
          key: 'leyyo.server.route.duplicate',
          code: 'leyyo.http.duplicate-route',
          message: `${route}${named(second)} is served by both ${first.where} and ${second.where}; ${second.where} is closed`,
          params: {
            route,
            ...(second.version === undefined ? {} : { version: second.version }),
            targets: [first.where, second.where],
            closed: second.where,
            hint: 'A method, a path and a version find one handler (a trailing / is ignored); the second one is never reached.',
            fix: `Give one of ${first.where} and ${second.where} another path, method or version (@Version), or remove one of them.`,
          },
        }
      : {
          key: 'leyyo.server.route.ambiguous',
          code: 'leyyo.http.ambiguous-route',
          message: `${first.method} ${first.path} of ${first.where} and ${route} of ${second.where} take the same requests; ${second.where} is closed`,
          params: {
            routes: [`${first.method} ${first.path}`, route],
            ...(second.version === undefined ? {} : { version: second.version }),
            targets: [first.where, second.where],
            closed: second.where,
            hint: 'Two routes of one method whose paths differ only in the names of their parameters match the same paths; no order can tell which one a request means.',
            fix: `Give one of them a fixed part that tells them apart (/categories/:id and /categories/by-slug/:slug), or remove one of them.`,
          },
        };
  }

  report(
    problem: RouteProblem,
    target: WarningTarget | undefined,
    isClosing = true,
    place?: ReportPlace,
  ): DeveloperError | undefined {
    // Passed through: the literal keys are in the problem objects (see the interface).
    // One mistake, two keys (a warning's are dot case, an error's kebab case): each names the
    // other, so the log, the answer and .TODO.md lead to the same case.
    const warning = developerWarnings.warn(
      // eslint-disable-next-line leyyo/developer-warning-key -- forwarded; the problem objects write it as a literal
      problem.key,
      problem.message,
      {
        ...problem.params,
        error: problem.code,
        ...(place?.where === undefined ? {} : { where: place.where }),
      },
      target,
    );
    if (place !== undefined && place.where === undefined && warning.where !== undefined) {
      place.where = warning.where;
    }
    if (!isClosing || this._isSuppressed(problem.key, target)) {
      return undefined;
    }
    // eslint-disable-next-line leyyo/developer-error-key -- the check that found the problem names its key as a literal
    return new DeveloperError(problem.code, problem.message, {
      ...problem.params,
      warning: problem.key,
    });
  }

  get shouldCloseUnsecured(): boolean {
    return (
      config.isLoaded &&
      CLOSING_ENVIRONMENTS.includes(deployment.environment) &&
      config.get(ServerConfig).shouldCloseUnsecuredRoutes
    );
  }

  /**
   * Whether an answer type says the handler returns nothing (`@Output('undefined')`, `void`), which a
   * 204 answers without a body; core asks a handler with an input to declare its output, so a 204
   * route with an input declares this one.
   */
  private _isNothing(output: TypeNode): boolean {
    return (
      output.kind === 'ref' &&
      output.args.length === 0 &&
      (output.name === 'undefined' || output.name === 'void')
    );
  }

  /** Whether `@Suppress` on the target or `suppress` of `WarningSettings` silences `key`. */
  private _isSuppressed(key: string, target: WarningTarget | undefined): boolean {
    if (target !== undefined && suppressions.reasonOf(key, target) !== undefined) {
      return true;
    }
    return settings.isLoaded && Object.hasOwn(settings.get(WarningSettings).suppress, key);
  }
}

/** The checks of a route at startup. */
export const routeChecks: RouteChecks = new RouteChecksImpl();
