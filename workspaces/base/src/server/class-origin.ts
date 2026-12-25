import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type AnyClass, findByFqn, getFqn, namespaceTool, packageGuard } from '@leyyo/core';

/** The file of a stack frame, a path or a `file:` URL, which may hold parentheses itself. */
const FRAME_FILE = /(?:^|[\s(])((?:file:\/\/|\/|[A-Za-z]:[\\/]).*):\d+:\d+\)?$/;

/** The helper that runs decorators when TypeScript compiles with `importHelpers`. */
const TSLIB = /[\\/]node_modules[\\/]tslib[\\/]/;

/** The controllers Leyyo ships; their packages decide how their routes are opened. */
const SHIPPED: ReadonlySet<string> = new Set([
  'leyyo.bulk.BulkController',
  'leyyo.cqrs.http.CqrsController',
  'leyyo.i18n.webhook.TextChangeController',
  'leyyo.infra.InfraController',
  'leyyo.infra.InfraMetricsController',
  'leyyo.playbook.hook.hooks.HooksController',
  'leyyo.playbook.hook.scheduler.SchedulerJobsController',
  'leyyo.scheduler.http.SchedulerController',
]);

/**
 * Who defined a controller: a package of Leyyo or the application; `unknown` when only its name
 * says Leyyo.
 */
type Origin = 'leyyo' | 'application' | 'unknown';

/**
 * Who defined a controller: a package of Leyyo or the application. The name alone does not say
 * so: an application may name its classes `leyyo.*` too.
 */
export interface ClassOrigin {
  /** Keeps the place that defines the class; `decorate` is the decorator that is running. */
  record(cls: object, decorate: (...args: never[]) => unknown): void;

  /**
   * `leyyo` for a class whose FQN begins with `leyyo.` and whose file is below a package.json named
   * `@leyyo/...`. A class that replaces one of a package (`@Overrider`) has its name and counts as
   * it. Without a file, or in a bundle that holds Leyyo's packages too, the name is all there is:
   * `leyyo` for a controller Leyyo ships, else `unknown`. A shipped name is never `application`:
   * below another package it is `unknown`.
   */
  originOf(cls: AnyClass): Origin;
}

class ClassOriginImpl implements ClassOrigin {
  /** The stack of each `@Controller`; its text is made only when it is read. */
  private readonly _stacks = new WeakMap<object, { readonly stack?: string }>();

  record(cls: object, decorate: (...args: never[]) => unknown): void {
    const holder: { stack?: string } = {};
    Error.captureStackTrace(holder, decorate);
    this._stacks.set(cls, holder);
  }

  originOf(cls: AnyClass): Origin {
    const fqn = getFqn(cls);
    if (fqn?.startsWith('leyyo.') !== true) {
      return 'application';
    }
    const file = this._fileOf(this._stacks.get(findByFqn(fqn) ?? cls)?.stack);
    if (file !== undefined) {
      if (this._isOfPackage(file)) {
        return 'leyyo';
      }
      if (!this._isBundle(file)) {
        // Perhaps a bundle that cannot be told: a health route is never closed for that.
        return SHIPPED.has(fqn) ? 'unknown' : 'application';
      }
    }
    return SHIPPED.has(fqn) ? 'leyyo' : 'unknown';
  }

  /** Whether the package.json above the file is one of Leyyo. */
  private _isOfPackage(file: string): boolean {
    return namespaceTool.packageOf(file)?.name.startsWith('@leyyo/') === true;
  }

  /**
   * Whether a file of the application may hold code of Leyyo: this module is bundled into the
   * application itself, or the guard of a package of Leyyo ran from the folder of the file.
   */
  private _isBundle(file: string): boolean {
    // Cloudflare Workers gives a module no URL.
    const own = (import.meta as { readonly url?: string }).url;
    return (
      own?.startsWith('file:') !== true ||
      !this._isOfPackage(fileURLToPath(own)) ||
      packageGuard.packageOf(file)?.startsWith('@leyyo/') === true
    );
  }

  /**
   * The file of the nearest frame, which ran the decorator: the one that defines the class;
   * `undefined` when that frame has none, never the file of a later one.
   */
  private _fileOf(stack: string | undefined): string | undefined {
    const frame = (stack ?? '').split('\n').find((l) => /^\s*at /.test(l) && !TSLIB.test(l));
    const found = FRAME_FILE.exec(frame ?? '')?.[1];
    if (found === undefined) {
      return undefined;
    }
    try {
      const file = found.startsWith('file:') ? fileURLToPath(found) : found;
      return isAbsolute(file) ? file : undefined;
    } catch {
      return undefined;
    }
  }
}

/** Who defined the controllers. */
export const classOrigin: ClassOrigin = new ClassOriginImpl();
