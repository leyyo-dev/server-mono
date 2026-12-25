import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { backgroundWork, lifecycle, provider } from '@leyyo/core';
import { GoogleFunctionsProvider } from '@leyyo/server-gcp';
import { defineEchoController } from '@leyyo/server/testing';
import { getTestServer } from '@google-cloud/functions-framework/testing';

// The fixture's word `defer-<ms>` leaves work of that many milliseconds after the answer.
defineEchoController();
// Read when the first call starts the application.
vi.stubEnv('SERVER_GCP_SETTLE_MS', '300');

GoogleFunctionsProvider.create().http({ contextPath: 'fn' }).attach();
GoogleFunctionsProvider.register('leyyo-settle');

const server = getTestServer('leyyo-settle');
let origin = '';

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve();
    });
  });
  origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterAll(async () => {
  server.close();
  await backgroundWork.settle();
  await lifecycle.stop();
  vi.unstubAllEnvs();
});

describe('the work a Cloud Run function call defers', () => {
  test('[server-t432] is waited for before the answer is written, as the function gets no CPU after it', async () => {
    const response = await fetch(`${origin}/fn/echo?word=defer-50`);
    assert.equal(response.status, 200);
    assert.equal(backgroundWork.pending, 0);
    assert.equal(provider.get(GoogleFunctionsProvider).settleMs, 300);
  });

  test('[server-t433] is left running past SERVER_GCP_SETTLE_MS, so a slow one never holds the answer', async () => {
    const startedAt = Date.now();
    const response = await fetch(`${origin}/fn/echo?word=defer-700`);
    const tookMs = Date.now() - startedAt;
    assert.equal(response.status, 200);
    assert.ok(tookMs >= 250 && tookMs < 650, `took ${String(tookMs)} ms`);
    assert.equal(backgroundWork.pending, 1);
    await backgroundWork.settle();
  });

  test('[server-t729] never holds the answer of another call that deferred nothing', async () => {
    const slow = fetch(`${origin}/fn/echo?word=defer-700`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(backgroundWork.pending, 1);
    const startedAt = Date.now();
    const quick = await fetch(`${origin}/fn/echo?word=hi`);
    const tookMs = Date.now() - startedAt;
    assert.equal(quick.status, 200);
    assert.ok(tookMs < 150, `took ${String(tookMs)} ms`);
    assert.equal((await slow).status, 200);
    await backgroundWork.settle();
  });
});
