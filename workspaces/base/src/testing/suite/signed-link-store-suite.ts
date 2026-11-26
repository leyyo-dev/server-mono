import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'vitest';
import type { SignedLinkStore } from '../../server/signed-links.ts';

/** An hour, in milliseconds. */
const HOUR_MS = 3_600_000;

/**
 * The shared tests of a store of signed links: `signedLinkStoreSuite('postgres', async () => store)`
 * runs them on an open store the test gives, each on new ids.
 */
export function signedLinkStoreSuite(
  name: string,
  storeOf: () => SignedLinkStore | Promise<SignedLinkStore>,
): void {
  describe(`signed link store: ${name}`, () => {
    test('[server-t352] marks a link once: true the first time, false after it', async () => {
      const store = await storeOf();
      const id = randomUUID();
      const ends = new Date(Date.now() + HOUR_MS);
      assert.equal(await store.use(id, ends), true);
      assert.equal(await store.use(id, ends), false);
      assert.equal(await store.use(randomUUID(), ends), true);
    });

    test('[server-t353] of calls at once for one link, exactly one marks it', async () => {
      const store = await storeOf();
      const id = randomUUID();
      const ends = new Date(Date.now() + HOUR_MS);
      const results = await Promise.all(Array.from({ length: 5 }, () => store.use(id, ends)));
      assert.equal(results.filter(Boolean).length, 1);
    });

    test('[server-t354] prune removes the marks of ended links only', async () => {
      const store = await storeOf();
      const ended = randomUUID();
      const open = randomUUID();
      const now = Date.now();
      await store.use(ended, new Date(now - HOUR_MS));
      await store.use(open, new Date(now + HOUR_MS));
      assert.ok((await store.prune(new Date(now))) >= 1);
      assert.equal(await store.use(open, new Date(now + HOUR_MS)), false);
      assert.equal(await store.use(ended, new Date(now - HOUR_MS)), true);
    });
  });
}
