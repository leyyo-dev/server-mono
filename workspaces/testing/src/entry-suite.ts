import { describe, onTestFinished, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

/** The options the suite builds the function with: a part of esbuild's `BuildOptions`. */
export interface EntryBuildOptions {
  readonly entryPoints: string[];
  readonly outfile: string;
  readonly bundle: boolean;
  readonly platform: 'node';
  readonly format: 'esm';
  readonly target: string;
  readonly keepNames: boolean;
  readonly conditions: string[];
  readonly banner: { js: string };
  readonly logLevel: 'warning';
  readonly external: string[];
}

/** Options of `entrySuite`. */
export interface EntrySuiteOptions {
  /** The id of the test: `server-t645`. */
  readonly id: string;
  /**
   * The path of the function's entry module. It serves the static files of the application
   * (`httpStatic.serve('/static')`), asks the provider for its handler and exports
   * `call(path)`: the status and the body the handler answers `GET path` with, and the
   * application's asset folder (`packageAssets.appDir`).
   */
  readonly entry: string;
  /** `build` of esbuild, which stays a dev dependency of the package under test. */
  readonly build: (options: EntryBuildOptions) => Promise<unknown>;
  /** Modules left out of the bundle: what only the platform's own runtime has. */
  readonly external?: readonly string[];
}

/** The text of the file the built function ships in its assets. */
const TEXT = 'from the entry module';

/**
 * The entry test of a function provider: the function is built (bundled) into a folder with its
 * `assets` next to it, and called by a main script of another folder, as a function platform
 * calls it with its own runtime as `process.argv[1]`. The application's asset folder is the one
 * next to the entry module only when the provider's `handler()` found it
 * (`functionEntry.useAssets` of `@leyyo/server`), and a file of it is answered.
 * `entrySuite({ id: 'server-t645', entry: fileURLToPath(new URL('entry/function.ts', import.meta.url)), build })`.
 */
export function entrySuite(options: EntrySuiteOptions): void {
  describe('the entry module', () => {
    // Bundling the function takes seconds on a cold disk.
    test(
      `[${options.id}] a built handler called from another main script finds the assets next to it`,
      { timeout: 60_000 },
      async () => {
        // The real path, as Node.js names a loaded module by it.
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'leyyo-entry-')));
        onTestFinished(() => {
          rmSync(root, { recursive: true, force: true });
        });
        const app = join(root, 'app', 'index.mjs');
        await options.build({
          entryPoints: [options.entry],
          outfile: app,
          bundle: true,
          platform: 'node',
          format: 'esm',
          target: 'node24',
          keepNames: true,
          conditions: ['@leyyo/server-mono'],
          // Bundled CommonJS dependencies call `require`, which an ES module lacks.
          banner: {
            js: "import { createRequire as __leyyoRequire } from 'node:module'; const require = __leyyoRequire(import.meta.url);",
          },
          logLevel: 'warning',
          external: [...(options.external ?? [])],
        });
        mkdirSync(join(root, 'app', 'assets', 'public'), { recursive: true });
        writeFileSync(join(root, 'app', 'assets', 'public', 'hello.txt'), TEXT);
        // The main script of the platform's runtime: another folder, without assets.
        mkdirSync(join(root, 'runtime'));
        const main = join(root, 'runtime', 'main.mjs');
        writeFileSync(
          main,
          [
            `import { call } from ${JSON.stringify(pathToFileURL(app).href)};`,
            `const answer = await call('/static/hello.txt');`,
            `process.stdout.write('\\nANSWER ' + JSON.stringify(answer) + '\\n', () => process.exit(0));`,
          ].join('\n'),
        );
        const { stdout } = await promisify(execFile)(process.execPath, [main], {
          cwd: join(root, 'runtime'),
          timeout: 30_000,
        });
        const line = stdout.split('\n').find((l) => l.startsWith('ANSWER '));
        assert.ok(line !== undefined, stdout);
        assert.deepEqual(JSON.parse(line.slice('ANSWER '.length)), {
          status: 200,
          body: TEXT,
          appDir: join(root, 'app', 'assets'),
        });
      },
    );
  });
}
