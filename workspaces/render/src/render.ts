import {
  builtin,
  container,
  DeveloperError,
  nameOf,
  provider,
  registry,
  setupError,
  Token,
} from '@leyyo/core';
import {
  httpBodyWriters,
  httpMaintenance,
  RouteMaintenanceError,
  type HttpBodyWriter,
  type HttpBodyWriterRoute,
  type HttpErrorCase,
  type HttpErrorFilter,
} from '@leyyo/server';
import { TemplateProvider, type TemplateData } from '@leyyo/template';
import { FQN } from './leyyo/namespace.ts';

/** The media type of a rendered page. */
const HTML = 'text/html; charset=utf-8';

/**
 * A template engine as a route names it (`prv.6.3`): its name in the `template` area, a DI token
 * that resolves to it, or the engine itself.
 */
export type RenderEngineRef = string | Token<TemplateProvider> | TemplateProvider;

/**
 * The template of a `@Render` route: its name, or picked by the answer (the body after
 * `@Output`), as `fileName` of `@Download`: `(r: OrderDto) => r.isDraft ? 'order-draft' : 'order-detail'`.
 */
export type RenderTemplate<R = never> = string | ((body: R) => string);

/**
 * Error pages by the name of the error (or of a class it extends: `RecordNotFoundError`,
 * `NotFoundError`) or by its status (`404`, `'500'`), each a template that gets `{ error }`.
 */
export type RenderErrorPages = Readonly<Record<string | number, string>>;

/** The options of `@Render`. */
export interface RenderOptions {
  /**
   * The template engine; the one attached, or the one of `httpRender.configure`, when left out.
   */
  readonly engine?: RenderEngineRef;
  /**
   * The error page of the route: a template that gets `{ error }` (the `ErrorResponse` of the
   * call, in its language) with the status of the error; the one of `httpRender.configure` when
   * left out, `false` for none (the standard error body, also for the pages of `errors`).
   */
  readonly error?: string | false;
  /**
   * The error pages of the route by the error's name or its status, asked before `error`: the
   * name (the error's own class first, then the classes it extends) before the status; a key of
   * the route replaces the same key of `httpRender.configure`.
   */
  readonly errors?: RenderErrorPages;
  /**
   * The page of the route while it is off for maintenance: a template that gets `{ error }` (its
   * params hold `reason` and `until`), with 503; the one of `httpRender.configure` when left out.
   * A page the maintenance command brings wins; without either the error page answers.
   */
  readonly maintenance?: string;
}

/** What `@Render` records: the template and its options. */
interface RenderEntry extends RenderOptions {
  readonly template: RenderTemplate<unknown>;
}

/** The options of `httpRender.configure`, for every `@Render` route of the application. */
export interface HttpRenderOptions {
  /** The template engine of the routes that name none. */
  readonly engine?: RenderEngineRef;
  /** The error page of the routes that name none (`error` of `@Render`). */
  readonly error?: string;
  /** The error pages by name or status of every route (`errors` of `@Render`). */
  readonly errors?: RenderErrorPages;
  /** The maintenance page of the routes that name none (`maintenance` of `@Render`). */
  readonly maintenance?: string;
}

/**
 * The pages of `@Render` routes: the application's defaults, set once at startup (the error page
 * of every `@Render` route, the engine).
 */
export interface HttpRender {
  /** The defaults of every `@Render` route. */
  readonly options: HttpRenderOptions;
  /** Sets the defaults, before the server mounts its routes. */
  configure(options: HttpRenderOptions): void;
  /** Forgets the defaults. Only for tests. */
  $testReset(): void;
}

class HttpRenderImpl implements HttpRender {
  private _options: HttpRenderOptions = {};

  get options(): HttpRenderOptions {
    return this._options;
  }

  configure(options: HttpRenderOptions): void {
    this._options = { ...options };
  }

  $testReset(): void {
    this._options = {};
  }
}

/** The defaults of the `@Render` routes: `httpRender.configure({ error: 'error' })`. */
export const httpRender: HttpRender = new HttpRenderImpl();

const renderDef = builtin(FQN.of('Render'), () =>
  registry.define<RenderEntry, 'method'>({
    fqn: FQN.of('Render'),
    targets: ['method'],
    contexts: ['http'],
    tags: ['http'],
  }),
);

/**
 * Answers the route as an HTML page of a template (the `template` area of `@leyyo/template`):
 * `@Render('order-detail')`, or a template picked by the answer:
 * `@Render((r: OrderDto) => (r.isDraft ? 'order-draft' : 'order-detail'))`. The template gets
 * `{ data }`, the answer the API would send as JSON (after `@Output`, required on the route); the
 * call's texts, context and application come through the helpers of the engine. An error of the
 * route is answered with its error page (`errors` by name or status, then `error`, each also of
 * `httpRender.configure`), else with the plain page of Leyyo.
 */
export const Render = renderDef.factory(
  <R>(template: RenderTemplate<R>, options: RenderOptions = {}) =>
    renderDef.decorate({ ...options, template: template as RenderTemplate<unknown> }),
);

/** A status of an error page: 4xx or 5xx. */
const ERROR_STATUS = /^[45][0-9]{2}$/;

/** The characters a value of HTML never holds as they are. */
const ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** A value written into HTML, escaped. */
function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

/**
 * The plain error page of Leyyo, for a `@Render` route without an error page of its own (or when
 * that one fails): the status, the message of the error (in the call's language) and of its
 * items, its name, the correlation id and the time, every value escaped; no style and no script,
 * and no text of its own, so it needs no engine and no translation.
 */
const plainErrorPage: HttpErrorFilter = ({ standard, body }) => {
  const header = standard.headers['Content-Language'];
  const language = typeof header === 'string' ? header : undefined;
  const items = (body.items ?? []).map((i) => `<li>${escapeHtml(i.message)}</li>`).join('');
  const footer = [body.name, body.correlation, new Date(body.time).toISOString()]
    .filter((v) => v !== undefined)
    .map(escapeHtml)
    .join(' · ');
  const page = [
    '<!doctype html>',
    `<html${language === undefined ? '' : ` lang="${escapeHtml(language)}"`}>`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(standard.status)} ${escapeHtml(body.name)}</title>`,
    '</head>',
    '<body>',
    '<main>',
    `<h1>${escapeHtml(standard.status)}</h1>`,
    `<p>${escapeHtml(body.message)}</p>`,
    ...(items === '' ? [] : [`<ul>${items}</ul>`]),
    `<p><small>${footer}</small></p>`,
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
  return { ...standard, body: page, contentType: HTML };
};

/** The template engine of a route: the one named, or the only one attached. */
function engineOf(entry: RenderEntry, where: string): TemplateProvider {
  const ref = entry.engine ?? httpRender.options.engine;
  if (ref instanceof TemplateProvider) {
    return ref;
  }
  const engines = provider
    .list()
    .filter((p): p is TemplateProvider => p instanceof TemplateProvider);
  if (ref instanceof Token) {
    const found: unknown = container.get(ref);
    if (found instanceof TemplateProvider) {
      return found;
    }
    throw new DeveloperError(
      'leyyo.http.render.no-engine',
      `${where} renders with the template engine of a token, which gives no template engine`,
      {
        target: where,
        token: ref.toString(),
        hint: 'A token of @Render resolves to a provider of the template area.',
        fix: 'Give the token of an attached template engine, its name, or the engine itself.',
      },
    );
  }
  const name = ref;
  const engine =
    name === undefined
      ? engines.length === 1
        ? engines[0]
        : undefined
      : provider.find(TemplateProvider, name);
  if (engine === undefined) {
    throw new DeveloperError(
      'leyyo.http.render.no-engine',
      name === undefined && engines.length > 1
        ? `${where} renders with one of several template engines; name it`
        : `${where} renders with a template engine${name === undefined ? '' : ` ${name}`}, and none is attached`,
      {
        target: where,
        engine: name,
        engines: engines.map((e) => e.name),
        hint: 'A @Render route renders with an engine of the template area, attached at startup.',
        fix: "Attach one (TemplateMustache.create().attach() of @leyyo/template-mustache), or name it: @Render('order-detail', { engine: 'mustache' }), httpRender.configure({ engine: 'mustache' }).",
      },
    );
  }
  return engine;
}

/** The body a template takes: an object, a list or nothing; never bytes, a text or one value. */
function dataOf(body: unknown, where: string): TemplateData {
  if (body === undefined || body === null) {
    return {};
  }
  if (typeof body !== 'object' || body instanceof Uint8Array) {
    throw new DeveloperError(
      'leyyo.http.render.invalid-body',
      `${where} answers ${body instanceof Uint8Array ? 'bytes' : typeof body}, which a page cannot show`,
      {
        target: where,
        hint: 'A @Render route answers a DTO, a list of DTOs or nothing; the template gets it as data.',
        fix: 'Answer an object of its @Output type, or leave @Render out to send the bytes or the text (@Download).',
      },
    );
  }
  return { data: body };
}

/** The writer of a `@Render` route, checked when the server mounts it. */
function writerOf(route: HttpBodyWriterRoute): HttpBodyWriter | undefined {
  const entries = registry.decoratorsOf(route.owner, { member: route.member });
  const entry = entries.find((e) => e.def === renderDef)?.options as RenderEntry | undefined;
  if (entry === undefined) {
    return undefined;
  }
  const where = `${nameOf(route.owner)}.${route.member}`;
  if (!route.hasOutput) {
    throw setupError(
      'leyyo.http.render.no-output',
      `${where} renders a page and declares no @Output`,
      {
        target: where,
        hint: 'A page shows what the API would send as JSON, nothing else; @Output says what that is (the user, 2026-11-10).',
        fix: `Add @Output(SomeDto) to ${where}, the shape the template reads under data.`,
      },
    );
  }
  if (entries.some((e) => e.def.fqn === 'leyyo.http.Download')) {
    throw setupError('leyyo.http.render.with-download', `${where} both renders and downloads`, {
      target: where,
      hint: '@Render answers an HTML page; @Download answers a file.',
      fix: `Keep one of them on ${where}.`,
    });
  }
  // Resolved at the mount, so a wrong engine stops the start (`prv.6.3`).
  const engine = engineOf(entry, where);
  const error = entry.error ?? httpRender.options.error;
  const maintenance = entry.maintenance ?? httpRender.options.maintenance;
  // While the route is off: the page of the maintenance command, else the maintenance template;
  // without them the error page answers like for any other error.
  const maintenanceFilter: HttpErrorFilter = ({ error: thrown, standard, body }) => {
    if (!(thrown instanceof RouteMaintenanceError)) {
      return undefined;
    }
    const page = httpMaintenance.find({
      method: route.method,
      path: route.path,
      owner: route.owner,
    })?.page;
    if (page !== undefined) {
      return { ...standard, body: page, contentType: HTML };
    }
    return maintenance === undefined
      ? undefined
      : {
          ...standard,
          body: engine.renderSync(maintenance, { error: body }),
          contentType: HTML,
        };
  };
  const pages = errorPagesOf(entry, where);
  /** An error page by a template: undefined when the error has none, so the next one answers. */
  const pageOf =
    (pick: (errorCase: HttpErrorCase) => string | undefined): HttpErrorFilter =>
    (errorCase) => {
      const template = pick(errorCase);
      return template === undefined
        ? undefined
        : {
            ...errorCase.standard,
            body: engine.renderSync(template, { error: errorCase.body }),
            contentType: HTML,
          };
    };
  // The maintenance page, the pages by name or status, the error page of the route, then the
  // plain page of Leyyo, which cannot fail; `false` keeps the standard error body. A page that
  // fails is skipped, so the next one answers.
  const filters: HttpErrorFilter[] =
    error === false
      ? []
      : [
          maintenanceFilter,
          ...(pages.size === 0
            ? []
            : [pageOf(({ error: thrown, standard }) => pageByKey(pages, thrown, standard.status))]),
          ...(error === undefined ? [] : [pageOf(() => error)]),
          plainErrorPage,
        ];
  const template = entry.template;
  return {
    write: (body) => ({
      body: engine.renderSync(
        typeof template === 'function' ? templateOf(template, body, where) : template,
        dataOf(body, where),
      ),
      contentType: HTML,
    }),
    filters,
  };
}

/**
 * The error pages of a route by key: the application's, with the route's over them; every key a
 * 4xx or 5xx status or the name of an error class.
 */
function errorPagesOf(entry: RenderEntry, where: string): ReadonlyMap<string, string> {
  const pages = new Map<string, string>(
    Object.entries({ ...httpRender.options.errors, ...entry.errors }),
  );
  const wrong = [...pages.keys()].filter((k) =>
    /^[0-9]/.test(k) ? !ERROR_STATUS.test(k) : !/^[A-Za-z_$][\w.$]*$/.test(k),
  );
  if (wrong.length > 0) {
    throw setupError(
      'leyyo.http.render.invalid-error-page',
      `${where} names error pages by ${wrong.join(', ')}, which are no error status or error name`,
      {
        target: where,
        keys: wrong,
        hint: 'An error page is picked by the name of the error (or of a class it extends) or by its status, 4xx or 5xx.',
        fix: "Key the pages by a name or a status: errors: { RecordNotFoundError: 'not-found', 404: 'missing', 500: 'oops' }.",
      },
    );
  }
  return pages;
}

/**
 * The page of an error: by the error's name, its own class first and then the classes it extends,
 * then by its status; `undefined` when none is given.
 */
function pageByKey(
  pages: ReadonlyMap<string, string>,
  thrown: unknown,
  status: number,
): string | undefined {
  const names: string[] = [];
  if (thrown instanceof Error) {
    names.push(thrown.name);
    for (
      let cls: unknown = thrown.constructor;
      typeof cls === 'function' && cls !== Error && cls !== Object;
      cls = Object.getPrototypeOf(cls)
    ) {
      names.push((cls as { name: string }).name);
    }
  }
  for (const name of names) {
    const page = pages.get(name);
    if (page !== undefined) {
      return page;
    }
  }
  return pages.get(String(status));
}

/** The template a route picks by its answer; a name, else a developer error. */
function templateOf(pick: (body: unknown) => string, body: unknown, where: string): string {
  const name: unknown = pick(body);
  if (typeof name !== 'string' || name === '') {
    throw new DeveloperError(
      'leyyo.http.render.no-template',
      `${where} picks no template for its answer`,
      {
        target: where,
        hint: 'A template given as a function is picked by the answer of every call; it gives the name of one.',
        fix: "Return a template name for every answer: (r: OrderDto) => (r.isDraft ? 'order-draft' : 'order-detail').",
      },
    );
  }
  return name;
}

httpBodyWriters.add(writerOf);
