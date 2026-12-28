import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { logger } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('GoogleFunctionsProvider'));

/** The body parsers of `body-parser` the Functions Framework puts in front of every function. */
const PARSERS = ['json', 'raw', 'text', 'urlencoded'] as const;

/** An Express middleware, as `body-parser` makes it. */
type Middleware = (req: object, res: unknown, next: (error?: unknown) => void) => void;

/** A factory of `body-parser` (`json`, `raw`, ...). */
type ParserFactory = (options?: unknown) => Middleware;

/** The exports of `body-parser` the hook replaces for a moment. */
type ParserModule = Record<(typeof PARSERS)[number], ParserFactory>;

/** The exports of the Functions Framework's `build/src/server.js` the hook wraps. */
interface ServerModule {
  getServer: (...args: unknown[]) => unknown;
}

/**
 * Keeps the Functions Framework from answering a body it cannot parse itself.
 *
 * The framework reads every body with `body-parser` before the function runs: strict JSON
 * (objects and arrays only), text and forms in a few charsets, decompressed. A body it refuses
 * (broken JSON, a top-level number, an unknown charset or content encoding) never reached the
 * function: Express answered it with its own HTML page, which carries the stack trace with the
 * paths of the server. The hook wraps the framework's server factory (`getServer`, which
 * `main.js` and `getTestServer` both call through its exports), and while it builds the server the
 * parsers it makes never fail: an error is dropped, so the request reaches the function, and
 * Leyyo reads the body itself within its own limits, with the same answers as every other
 * provider: from `rawBody` when the parser kept the bytes, else from the request stream when the
 * parser did not read it; a body the parser read and lost is recorded (`isLost`).
 *
 * In front of a function of Leyyo (`own`) no parser reads at all: the framework takes a body of up
 * to 1 GiB, decompressed, before the function runs, so a small gzip body would fill the memory
 * whatever the limit of its route. Leyyo reads the stream itself, within the route's limits. Any
 * other function of the same source (`functionsFramework.http`, a CloudEvent) keeps the bodies the
 * framework reads for it.
 */
export interface BodyParsers {
  /**
   * Wraps the framework's server factory once; later calls do nothing. When the framework's
   * files are not where this version expects them, a warning is logged and the framework keeps
   * its own answers.
   */
  install(): void;

  /** Marks a function of Leyyo, which reads the request stream itself. */
  own(handler: object): void;

  /** Whether the framework read the body of `req` and lost it (a broken compressed body). */
  isLost(req: object): boolean;
}

class BodyParsersImpl implements BodyParsers {
  private _isInstalled = false;
  /** The requests whose body a parser read and could not keep. */
  private readonly _lost = new WeakSet<object>();
  /** The functions of Leyyo (`own`). */
  private readonly _own = new WeakSet();

  install(): void {
    if (this._isInstalled) {
      return;
    }
    this._isInstalled = true;
    try {
      const require = createRequire(import.meta.url);
      const serverPath = join(
        dirname(require.resolve('@google-cloud/functions-framework')),
        'server.js',
      );
      const server = require(serverPath) as Partial<ServerModule>;
      const parsers = createRequire(serverPath)('body-parser') as Partial<ParserModule>;
      const getServer = server.getServer;
      if (
        typeof getServer !== 'function' ||
        PARSERS.some((name) => typeof parsers[name] !== 'function')
      ) {
        log.warn('the Functions Framework has no getServer or body parsers; its answers stay');
        return;
      }
      server.getServer = (...args: unknown[]): unknown =>
        this._withParsers(parsers as ParserModule, this._isOwn(args[0]), () => getServer(...args));
    } catch (e) {
      log.warn('the Functions Framework could not be hooked; its answers stay', e);
    }
  }

  own(handler: object): void {
    this._own.add(handler);
  }

  private _isOwn(handler: unknown): boolean {
    return typeof handler === 'function' && this._own.has(handler);
  }

  isLost(req: object): boolean {
    return this._lost.has(req);
  }

  /**
   * Runs `build` with parsers that never read (a function of Leyyo) or never fail (any other),
   * then puts the originals back.
   */
  private _withParsers(parsers: ParserModule, isOwn: boolean, build: () => unknown): unknown {
    const originals = { ...parsers };
    for (const name of PARSERS) {
      parsers[name] = (options) => (isOwn ? skipBody : this._tolerant(originals[name](options)));
    }
    try {
      return build();
    } finally {
      Object.assign(parsers, originals);
    }
  }

  /** A parser whose error lets the request go on to the function. */
  private _tolerant(parse: Middleware): Middleware {
    return (req, res, next) => {
      parse(req, res, (error) => {
        if (error !== undefined && !('rawBody' in req) && isEnded(req)) {
          this._lost.add(req);
        }
        next();
      });
    };
  }
}

/** Stands for a parser in front of a function of Leyyo: the body stays unread. */
const skipBody: Middleware = (_req, _res, next) => {
  next();
};

/** Whether a request stream was read to its end. */
function isEnded(req: object): boolean {
  return (req as { readableEnded?: boolean }).readableEnded === true;
}

/** The hook of the Functions Framework's body parsers. */
export const bodyParsers: BodyParsers = new BodyParsersImpl();
