import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { fileURLToPath } from 'node:url';
import { ENTRY_TIMEOUT_MS, entryRun } from '@leyyo/server-testing';
import { build } from 'esbuild';

describe('the entry module', () => {
  test(
    '[server-t650] a built handler called from another main script finds the assets next to it',
    { timeout: ENTRY_TIMEOUT_MS },
    async () => {
      const run = await entryRun({
        entry: fileURLToPath(new URL('entry/function.ts', import.meta.url)),
        build,
      });
      assert.deepEqual(run.answer, run.expected);
    },
  );
});
