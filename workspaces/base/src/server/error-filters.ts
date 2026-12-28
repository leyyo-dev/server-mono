import {
  type AnyClass,
  type BaseError,
  builtin,
  type ErrorResponse,
  logger,
  registry,
  testResets,
} from '@leyyo/core';
import type { HttpReply, HttpRequest } from './provider.ts';
import { FQN } from '../leyyo/namespace.ts';

/** An error to answer, as an error filter sees it. */
export interface HttpErrorCase {
  /** The error as it is: its class, its params (sensitive ones too), its causes. */
  readonly error: BaseError;
  /**
   * The standard answer: the status (`$status` of the error, else 500), `Content-Language`, the
   * status text, and `body`; a filter may answer it with changes: `{ ...standard, headers }`.
   */
  readonly standard: HttpReply;
  /**
   * The body of the standard answer (`ErrorResponse` of `@leyyo/core`): in the language of the
   * call, hidden behind `leyyo.core.InternalError` for 5xx.
   */
  readonly body: ErrorResponse;
  /** The request, when the error belongs to a route's call; a provider's own errors have none. */
  readonly request?: HttpRequest;
  /**
   * `true` when the error ends a stream of server-sent events that is answering already: only the
   * body of the filter's reply is sent, as the data of the `error` event (a string as it is, other
   * bodies as JSON); its status, headers and content type are gone already.
   */
  readonly isStreamEvent?: boolean;
}

/**
 * Gives the answer of an error, or `undefined` to let the next filter answer; the standard answer
 * is the last. It runs in the context of the call (`asl`, `callLanguage`), synchronously; one that
 * throws is logged and skipped.
 */
export type HttpErrorFilter = (errorCase: HttpErrorCase) => HttpReply | undefined;

/**
 * The ready filter of RFC 9457 (`application/problem+json`): `type` is the error's name, `detail` its message, `instance` the correlation id, `status` the HTTP status;
 * `params`, `items`, `time` and `services` follow as extension members.
 * `httpErrorFilters.add(problemJsonFilter)` for the application, `@ErrorFilter(problemJsonFilter)`
 * for a controller or a route.
 * @see RFC 9457
 */
export const problemJsonFilter: HttpErrorFilter = ({ standard, body }) => {
  const { name, message, correlation, ...rest } = body;
  const problem = {
    type: name,
    status: standard.status,
    detail: message,
    ...(correlation === undefined ? {} : { instance: correlation }),
    ...rest,
  };
  return { ...standard, body: JSON.stringify(problem), contentType: 'application/problem+json' };
};

/** The error filters of the application, asked after those of the route and its controller. */
export interface HttpErrorFilters {
  /** The application's filters, in the order they were added. */
  readonly filters: readonly HttpErrorFilter[];
  /**
   * Adds a filter for every error answer of the application, also for the errors outside a
   * route (a route that is not found, a body that cannot be read); asked in the order added.
   */
  add(filter: HttpErrorFilter): void;
  /** The filters of a route: its own (`@ErrorFilter` on the method), then its controller's. */
  ofRoute(cls: AnyClass, member: string): readonly HttpErrorFilter[];
  /**
   * The answer of the first filter that gives one: `own` first (a route's), then the
   * application's; `undefined` when none does.
   */
  answer(errorCase: HttpErrorCase, own?: readonly HttpErrorFilter[]): HttpReply | undefined;
  /** Forgets the application's filters. Only for tests. */
  $testReset(): void;
}

const log = logger.named(FQN.of('ErrorFilters'));

const errorFilterDef = builtin(FQN.of('ErrorFilter'), () =>
  registry.define<readonly HttpErrorFilter[], 'class' | 'method'>({
    fqn: FQN.of('ErrorFilter'),
    targets: ['class', 'method'],
    contexts: ['http'],
    tags: ['http'],
  }),
);

/**
 * Error filters of a controller (on the class) or of a route (on the method), asked before the
 * application's: `@ErrorFilter(problemJson)`. The route's come first, then its controller's.
 */
export const ErrorFilter = errorFilterDef.factory((...filters: HttpErrorFilter[]) =>
  errorFilterDef.decorate(filters),
);

class HttpErrorFiltersImpl implements HttpErrorFilters {
  private _filters: HttpErrorFilter[] = [];

  get filters(): readonly HttpErrorFilter[] {
    return this._filters;
  }

  add(filter: HttpErrorFilter): void {
    this._filters.push(filter);
  }

  ofRoute(cls: AnyClass, member: string): readonly HttpErrorFilter[] {
    const entries = registry.decoratorsOf(cls, { def: errorFilterDef });
    const of = (isOwn: (m: string | undefined) => boolean): HttpErrorFilter[] =>
      entries
        .filter((e) => isOwn(e.member))
        .flatMap((e) => e.options as readonly HttpErrorFilter[]);
    return [...of((m) => m === member), ...of((m) => m === undefined)];
  }

  answer(errorCase: HttpErrorCase, own: readonly HttpErrorFilter[] = []): HttpReply | undefined {
    for (const filter of own.length === 0 ? this._filters : [...own, ...this._filters]) {
      try {
        const reply = filter(errorCase);
        if (reply !== undefined) {
          return reply;
        }
      } catch (e) {
        // Code of the application: an error page never hides the error, the next one answers.
        log.error('an error filter failed and is skipped', e, {
          error: errorCase.body.name,
        });
      }
    }
    return undefined;
  }

  $testReset(): void {
    this._filters = [];
  }
}

/** The error filters of the application: `httpErrorFilters.add(problemJson)`. */
export const httpErrorFilters: HttpErrorFilters = new HttpErrorFiltersImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.http-server.error-filters', () => {
  httpErrorFilters.$testReset();
});
