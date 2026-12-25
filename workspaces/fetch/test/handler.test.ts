// The handler of a fetch platform: the start on the first call, the platform's waitUntil, and the
// wait for deferred work without one.
import { afterAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { backgroundWork, lifecycle } from '@leyyo/core';
import { FetchProvider } from '@leyyo/server-fetch';
import { defineEchoController } from '@leyyo/server/testing';

// The fixture's word `defer-<ms>` leaves work of that many milliseconds after the answer.
defineEchoController();
FetchProvider.create().fetch({ settleMs: 300 }).http({ contextPath: 'fn' }).attach();
const handler = FetchProvider.handler();

const request = (word: string): Request => new Request(`https://example.test/fn/echo?word=${word}`);

afterAll(async () => {
  await backgroundWork.settle();
  await lifecycle.stop();
});

describe('the fetch handler', () => {
  test('[server-t474] starts the application on the first call and hands deferred work to the waitUntil of the platform', async () => {
    const kept: Promise<unknown>[] = [];
    const response = await handler(request('defer-50'), {}, { waitUntil: (w) => kept.push(w) });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { word: 'defer-50' });
    assert.equal(lifecycle.state, 'running');
    // The answer did not wait for the work: the platform keeps it.
    assert.equal(kept.length, 1);
    await Promise.all(kept);
  });

  test('[server-t475] without a waitUntil the answer waits for the deferred work at most settleMs', async () => {
    const startedAt = Date.now();
    const quick = await handler(request('defer-50'));
    assert.equal(quick.status, 200);
    assert.equal(backgroundWork.pending, 0);
    const slow = await handler(request('defer-700'));
    const tookMs = Date.now() - startedAt;
    assert.equal(slow.status, 200);
    assert.ok(tookMs < 650, `took ${String(tookMs)} ms`);
    assert.equal(backgroundWork.pending, 1);
    await backgroundWork.settle();
  });

  test('[server-t730] never holds the answer of another call that deferred nothing', async () => {
    const slow = handler(request('defer-700'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(backgroundWork.pending, 1);
    const startedAt = Date.now();
    const quick = await handler(request('hi'));
    const tookMs = Date.now() - startedAt;
    assert.equal(quick.status, 200);
    assert.ok(tookMs < 150, `took ${String(tookMs)} ms`);
    assert.equal((await slow).status, 200);
    await backgroundWork.settle();
  });
});
