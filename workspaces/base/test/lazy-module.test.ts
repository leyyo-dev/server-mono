import { strict as assert } from 'node:assert';
import { describe, test } from 'vitest';
import { testMatch } from '@leyyo/core/testing';
import { LazyModule } from '../src/server/lazy-module.ts';

describe('a dependency loaded at its first use', () => {
  test('[server-t424] is imported once, at the first load; calls that come meanwhile share it', async () => {
    let imports = 0;
    const lazy = new LazyModule(() => {
      imports++;
      return Promise.resolve({ name: 'qs' });
    });
    assert.equal(imports, 0);
    assert.equal(lazy.loaded, undefined);
    const [first, second] = await Promise.all([lazy.load(), lazy.load()]);
    assert.equal(first, second);
    assert.equal(lazy.loaded, first);
    assert.equal(await lazy.load(), first);
    assert.equal(imports, 1);
  });

  test('[server-t425] a failed import is thrown to its caller and tried again by the next load', async () => {
    let imports = 0;
    const lazy = new LazyModule(() => {
      imports++;

      return imports === 1 ? Promise.reject(new Error('not found')) : Promise.resolve(42);
    });
    await assert.rejects(lazy.load(), testMatch.error({ message: 'not found' }));
    assert.equal(lazy.loaded, undefined);
    assert.equal(await lazy.load(), 42);
    assert.equal(imports, 2);
  });

  test('[server-t426] a preload starts the import without waiting and never rejects; the first use waits for it', async () => {
    let imports = 0;
    const failing = new LazyModule(() => {
      imports++;

      return Promise.reject(new Error('not found'));
    });
    failing.preload();
    await assert.rejects(failing.load(), testMatch.error({ message: 'not found' }));
    const lazy = new LazyModule(() => Promise.resolve('busboy'));
    lazy.preload();
    assert.equal(lazy.loaded, undefined);
    assert.equal(await lazy.load(), 'busboy');
    assert.ok(imports >= 1);
  });
});
