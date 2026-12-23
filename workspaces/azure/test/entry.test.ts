import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { fileURLToPath } from 'node:url';
import { ENTRY_TIMEOUT_MS, entryRun } from '@leyyo/server-testing';
import { build } from 'esbuild';

describe('the entry module', () => {
  test(
    '[server-t647] a built handler called from another main script finds the assets next to it',
    { timeout: ENTRY_TIMEOUT_MS },
    async () => {
      const run = await entryRun({
        entry: fileURLToPath(new URL('entry/function.ts', import.meta.url)),
        build,
        // Only the Functions host has it; the SDK asks for it when a function is registered.
        external: ['@azure/functions-core'],
      });
      assert.deepEqual(run.answer, run.expected);
    },
  );
});
