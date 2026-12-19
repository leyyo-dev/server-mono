import { afterEach, describe, onTestFinished, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { nodeAssetSource, packageAssets } from '@leyyo/core';
import { functionEntry } from '@leyyo/server';

/** A provider's `handler()`: it looks for the assets of the module that called it. */
function handler(): void {
  functionEntry.useAssets();
}

/** A provider's `register()`: it asks for the handler itself. */
function register(): void {
  handler();
}

/** An entry module in a folder of its own, with an `assets` folder next to it when asked. */
async function entryOf(hasAssets: boolean): Promise<{ dir: string; ask: (f: () => void) => void }> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'leyyo-entry-')));
  onTestFinished(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  if (hasAssets) {
    mkdirSync(join(dir, 'assets'));
  }
  const file = join(dir, 'entry.mjs');
  writeFileSync(file, 'export const ask = (handler) => handler();\n');
  const loaded = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as {
    ask: (f: () => void) => void;
  };
  return { dir, ask: loaded.ask };
}

describe('the entry module of a function', () => {
  afterEach(() => {
    // The folder next to the main script again, which counts as not chosen.
    packageAssets.useAppDir(nodeAssetSource.appLocation());
  });

  test('[server-t651] the entry module is the caller of the provider, also through a method of the provider', async () => {
    const entry = await entryOf(true);
    entry.ask(register);
    assert.equal(packageAssets.appDir, join(entry.dir, 'assets'));
  });

  test("[server-t652] the assets next to the entry module become the application's, unless it chose a folder or has none there", async () => {
    const initial = packageAssets.appDir;
    // No assets folder next to the entry module: the folder next to the main script stays.
    const bare = await entryOf(false);
    bare.ask(handler);
    assert.equal(packageAssets.appDir, initial);

    const entry = await entryOf(true);
    entry.ask(handler);
    assert.equal(packageAssets.appDir, join(entry.dir, 'assets'));

    // A folder the application chose is never replaced.
    const other = await entryOf(true);
    other.ask(handler);
    assert.equal(packageAssets.appDir, join(entry.dir, 'assets'));
  });
});
