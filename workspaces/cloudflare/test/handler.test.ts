// The Worker's fetch handler: the start on the first call, the ray id as the correlation id of a
// request without one, and the Worker's waitUntil.
import { afterAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { backgroundWork, lifecycle } from '@leyyo/core';
import { CloudflareWorkersProvider } from '@leyyo/server-cloudflare';
import { defineEchoController } from '@leyyo/server/testing';

// The fixture's word `defer-<ms>` leaves work of that many milliseconds after the answer.
defineEchoController();
CloudflareWorkersProvider.create().http({ contextPath: 'fn' }).attach();
const handler = CloudflareWorkersProvider.handler();

const request = (word: string, headers: Record<string, string> = {}): Request =>
  new Request(`https://worker.test/fn/echo?word=${word}`, { headers });

afterAll(async () => {
  await backgroundWork.settle();
  await lifecycle.stop();
});

describe('the Workers handler', () => {
  test("[server-t613] the ray id is the correlation id of a request without one, and deferred work goes to the Worker's waitUntil", async () => {
    const kept: Promise<unknown>[] = [];
    const context = { waitUntil: (w: Promise<unknown>) => kept.push(w) };
    const rayed = await handler(request('defer-50', { 'cf-ray': 'ray-1' }), {}, context);
    assert.equal(lifecycle.state, 'running');
    assert.equal(rayed.status, 200);
    assert.equal(rayed.headers.get('correlation-id'), 'ray-1');
    // The answer did not wait for the work: the Worker keeps it.
    assert.equal(kept.length, 1);
    await Promise.all(kept);

    const own = await handler(request('hi', { 'cf-ray': 'ray-2', 'correlation-id': 'own-1' }));
    assert.equal(own.headers.get('correlation-id'), 'own-1');
    const plain = await handler(request('hi'));
    assert.notEqual(plain.headers.get('correlation-id'), null);
  });
});
