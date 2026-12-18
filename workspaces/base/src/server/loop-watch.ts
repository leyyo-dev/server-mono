import { logger, testResets } from '@leyyo/core';

/** How often the watch looks at the event loop. */
const TICK_MS = 100;

const log = logger.named('leyyo.http.LoopWatch');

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
  /** Marks a call of `route` as running; `leave` marks its end, once per `enter`. */
  enter(route: string): void;
  /** Marks the end of a call of `route` that `enter` marked. */
  leave(route: string): void;
  /** The routes running now, with their number of calls. */
  readonly running: ReadonlyMap<string, number>;
}

class LoopWatchImpl implements LoopWatch {
  private readonly _running = new Map<string, number>();
  /**
   * The routes that ran since the last tick: a synchronous hold usually ends with its call
   * before the late tick runs, so the routes running at the tick alone would miss it.
   */
  private _touched = new Set<string>();
  private _timer: NodeJS.Timeout | undefined;
  private _thresholdMs = 0;
  private _expectedAt = 0;

  get running(): ReadonlyMap<string, number> {
    return this._running;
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
  }

  enter(route: string): void {
    this._running.set(route, (this._running.get(route) ?? 0) + 1);
    this._touched.add(route);
  }

  // A pair of calls instead of a closure a call (server-532).
  leave(route: string): void {
    const left = (this._running.get(route) ?? 1) - 1;
    if (left > 0) {
      this._running.set(route, left);
    } else {
      this._running.delete(route);
    }
  }

  private _tick(): void {
    const now = performance.now();
    const heldMs = Math.round(now - this._expectedAt);
    this._expectedAt = now + TICK_MS;
    const routes = [...new Set([...this._touched, ...this._running.keys()])];
    this._touched = new Set(this._running.keys());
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
