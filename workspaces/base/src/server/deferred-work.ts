import { asl, logger } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

const log = logger.named(FQN.of('DeferredWork'));

/**
 * The work one call of a function platform defers (`asl.defer`, `backgroundWork.defer`), for a
 * platform with no `waitUntil` of its own: the call runs with one that collects its work here, so
 * its answer waits for that work only, never for the work of another call of the process.
 */
export class DeferredWork {
  private readonly _tech: string;
  private readonly _pending = new Set<Promise<unknown>>();

  constructor(tech: string) {
    this._tech = tech;
  }

  /** Runs the call; what it defers, also from work deferred before, is collected. */
  run<T>(call: () => Promise<T>): Promise<T> {
    return asl.run('http', call, {
      waitUntil: (work) => {
        this._pending.add(work);
        // Deferred work never rejects.
        void work.then(() => this._pending.delete(work));
      },
    });
  }

  /**
   * Waits for the collected work, at most `limitMs`; at once when there is none. Work still
   * running at the limit is logged as a warning (`pending`) and left; `0` waits for nothing.
   */
  async settle(limitMs: number): Promise<void> {
    if (limitMs <= 0 || this._pending.size === 0) {
      return;
    }
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<false>((resolve) => {
      timer = setTimeout(() => {
        resolve(false);
      }, limitMs);
    });
    const isSettled = await Promise.race([this._idle(), expired]);
    clearTimeout(timer);
    if (!isSettled) {
      log.warn('deferred work is still running when the function answers; it is left', {
        provider: this._tech,
        pending: this._pending.size,
        limitMs,
      });
    }
  }

  /** Resolves once nothing is pending, also the work deferred while waiting. */
  private async _idle(): Promise<true> {
    while (this._pending.size > 0) {
      await Promise.all(this._pending);
    }
    return true;
  }
}
