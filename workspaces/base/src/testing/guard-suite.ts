import { describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { DeveloperError, packageGuard } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';

/**
 * The guard tests of a package (`src/guard.ts`, the first import of its entry point): it is
 * registered under its shared symbol, and loading a second copy fails with
 * `leyyo.core.package.duplicate`. `resets` are the packages forgotten before loading again (the
 * core and the packages it loads first). `file` is the number of the test file.
 * `guardSuite(3, '@leyyo/server-aws', () => import('@leyyo/server-aws'), ['@leyyo/core', '@leyyo/server'])`.
 */
export function guardSuite(
  file: number,
  packageName: string,
  load: () => Promise<unknown>,
  resets: readonly string[] = ['@leyyo/core'],
): void {
  const id = String(file);
  describe(`[${id}.1] one copy per process`, () => {
    test(`[${id}.1.1] the key is set on globalThis under the shared symbol`, async () => {
      await load();
      assert.equal(
        (globalThis as Record<symbol, unknown>)[Symbol.for(`${packageName}/registry`)],
        true,
      );
      assert.equal(packageGuard.has(packageName), true);
    });

    test(`[${id}.1.2] importing the package again throws a duplicate-package error with its name`, async () => {
      await load();
      vi.resetModules();
      for (const name of resets) {
        packageGuard.$testReset(name);
      }
      const error = await testTool.rejectionOf(load());
      assert.ok(error instanceof DeveloperError);
      assert.equal(error.code, 'leyyo.core.package.duplicate');
      assert.equal(error.params['packageName'], packageName);
    });
  });
}
