import { logger, testResets } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** How often the watch looks at the event loop. */
const TICK_MS = 100;

const log = logger.named(FQN.of('LoopWatch'));

/**
 * Watches the event loop while the server listens (server-526): when a tick comes late by
 * `SERVER_LOOP_HOLD_WARN_MS` or more, one synchronous piece of work held the process that long,
 * and every other call (health probes too) waited. It logs a warning with the routes that ran
 * since the tick before, so a slow route is seen without a profiler.
 */
export interface LoopWatch {
  /** Starts watching; `thresholdMs` 0 watches nothing. A running watch takes the new threshold. */
  start(thresholdMs: number): void;
  /** Stops watching. */
  stop(): void;
  /**
   * Marks a call of `route` as running; `leave` marks its end, once per `enter`. While the watch
   * is off nothing is marked.
   */
  enter(route: string): void;
  /** Marks the end of a call of `route` that `enter` marked. */
  leave(route: string): void;
  /** The routes running now, with their number of calls. */
  readonly running: ReadonlyMap<string, number>;
}

/** A route in the watch: its calls running now, and whether one ran since the last tick. */
interface WatchedRoute {
  count: number;
  /**
   * A synchronous hold usually ends with its call before the late tick runs, so the routes
   * running at the tick alone would miss it.
   */
  isTouched: boolean;
}

class LoopWatchImpl implements LoopWatch {
  /**
   * By route, kept once a route was called (their number is the number of routes): a call is two
   * lookups, never an entry made and dropped again (server-532).
   */
  private readonly _routes = new Map<string, WatchedRoute>();
  private _timer: NodeJS.Timeout | undefined;
  private _thresholdMs = 0;
  private _expectedAt = 0;

  get running(): ReadonlyMap<string, number> {
    const running = new Map<string, number>();
    for (const [route, watched] of this._routes) {
      if (watched.count > 0) {
        running.set(route, watched.count);
      }
    }
    return running;
  }

  start(thresholdMs: number): void {
    this._thresholdMs = thresholdMs;
    if (thresholdMs <= 0) {
      this.stop();
      return;
    }
    if (this._timer !== undefined) {
      return;
    }
    this._expectedAt = performance.now() + TICK_MS;
    this._timer = setInterval(() => {
      this._tick();
    }, TICK_MS);
    // The watch never keeps the process alive.
    this._timer.unref();
  }

  stop(): void {
    if (this._timer !== undefined) {
      clearInterval(this._timer);
      this._timer = undefined;
    }
    // Nothing is counted while it is off (`enter`), so what was counted is dropped with it.
    this._routes.clear();
  }

  enter(route: string): void {
    // Off (`SERVER_LOOP_HOLD_WARN_MS=0`, or a server that does not listen yet): nobody reads the
    // routes, so none is counted (prd.11, server-532).
    if (this._timer === undefined) {
      return;
    }
    const watched = this._routes.get(route);
    if (watched === undefined) {
      this._routes.set(route, { count: 1, isTouched: true });
    } else {
      watched.count++;
      watched.isTouched = true;
    }
  }

  leave(route: string): void {
    const watched = this._timer === undefined ? undefined : this._routes.get(route);
    // A call that entered while the watch was off, or before it was stopped, left nothing here.
    if (watched !== undefined && watched.count > 0) {
      watched.count--;
    }
  }

  private _tick(): void {
    const now = performance.now();
    const heldMs = Math.round(now - this._expectedAt);
    this._expectedAt = now + TICK_MS;
    // The routes that ran since the tick before; a route still running counts for the next one too.
    const routes: string[] = [];
    for (const [route, watched] of this._routes) {
      if (watched.isTouched || watched.count > 0) {
        routes.push(route);
      }
      watched.isTouched = watched.count > 0;
    }
    if (heldMs < this._thresholdMs) {
      return;
    }
    log.warn('the event loop was held', {
      heldMs,
      thresholdMs: this._thresholdMs,
      routes,
      hint: 'One synchronous piece of work (a large copy, a parse, a hash, a sync file call) held the process; every other call, health probes too, waited that long.',
      fix: 'Find the work in the routes listed (a profile: node --cpu-prof), move it off the loop (a stream, a worker thread, an isolated controller) or make it smaller.',
    });
  }
}

/** The watch of the event loop of the HTTP server. */
export const loopWatch: LoopWatch = new LoopWatchImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.http-server.loop-watch', () => {
  loopWatch.stop();
});
