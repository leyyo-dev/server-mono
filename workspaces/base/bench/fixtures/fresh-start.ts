// Starts the application of `shop.ts` in a fresh isolate and gives the times it measured itself.
// Only bench files import this file.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { build } from 'esbuild';

/** What a fresh start runs. */
export interface FreshStartOptions {
  /** The controllers, five routes each. */
  readonly resources: number;
  /** The requests after the first call of each of the three routes asked; `0` for none. */
  readonly laterRequests: number;
}

/** The times a fresh start measured, in milliseconds. */
export interface FreshStartTimes {
  /** Decorating the classes of the resources. */
  readonly decorateMs: number;
  /** Attaching the server and mounting the controllers. */
  readonly mountMs: number;
  /** Decorating, mounting and the first answer: the start without loading the packages. */
  readonly firstAnswerMs: number;
  /** The first call of the process. */
  readonly firstCallMs: number;
  /** The first call of a second route (a list). */
  readonly secondRouteMs: number;
  /** The first call of a third route (a create with a body). */
  readonly thirdRouteMs: number;
  /** The median of the later requests. */
  readonly laterMedianMs: number;
  /** The 99th percentile of the later requests. */
  readonly laterP99Ms: number;
  /** The later requests together. */
  readonly laterSumMs: number;
}

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
/** The worker as one JavaScript file; below `node_modules`, so git and the tools skip it. */
const BUNDLE = join(ROOT, 'node_modules', '.cache', 'leyyo-bench', 'fresh.mjs');

class FreshStart {
  private _built: Promise<void> | undefined;

  /**
   * Whether the packages are built (`npm run build`): a fresh start runs the built packages, as a
   * deployed application does, never the sources through a loader (its source maps alone cost a
   * start tens of milliseconds at the first stack that is read).
   */
  get isBuilt(): boolean {
    return existsSync(join(ROOT, 'dist', 'index.js'));
  }

  /** Runs one start in a new worker and waits for its times. */
  async run(options: FreshStartOptions): Promise<FreshStartTimes> {
    await (this._built ??= this._build());
    return new Promise((resolve, reject) => {
      // Without the flags of this process (a loader, source maps): a plain start.
      const worker = new Worker(BUNDLE, { workerData: options, execArgv: [] });
      worker.once('message', (times: FreshStartTimes) => {
        resolve(times);
        void worker.terminate();
      });
      worker.once('error', reject);
    });
  }

  /** Writes the worker and its fixtures as JavaScript (TC39 decorators), the packages left out. */
  private async _build(): Promise<void> {
    await build({
      entryPoints: [fileURLToPath(new URL('./fresh.ts', import.meta.url))],
      outfile: BUNDLE,
      bundle: true,
      packages: 'external',
      format: 'esm',
      platform: 'node',
      target: 'es2025',
      logLevel: 'error',
    });
  }
}

/** Fresh starts of the bench application. */
export const freshStart = new FreshStart();
