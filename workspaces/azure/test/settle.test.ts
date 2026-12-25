import { afterAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import type * as AzureModule from '@azure/functions';
import { backgroundWork, lifecycle } from '@leyyo/core';
import { AzureFunctionsProvider, azureFunctions } from '@leyyo/server-azure';
import { defineEchoController } from '@leyyo/server/testing';

vi.mock('@azure/functions', async (original) => {
  const actual = await original<typeof AzureModule>();
  return { ...actual, app: { ...actual.app, http: vi.fn() } };
});

// The fixture's word `defer-<ms>` leaves work of that many milliseconds after the answer.
defineEchoController();

AzureFunctionsProvider.create().http({ contextPath: 'fn' }).functions({ settleMs: 300 }).attach();
const handler = AzureFunctionsProvider.handler();

const request = (word: string) =>
  new azureFunctions.HttpRequest({
    method: 'GET',
    url: `https://app.azurewebsites.net/api/fn/echo?word=${word}`,
    params: { path: 'fn/echo' },
  });

afterAll(async () => {
  await backgroundWork.settle();
  await lifecycle.stop();
});

describe('the work an Azure call defers', () => {
  test('[server-t430] is waited for before Azure gets the answer, as nothing keeps it going after the function returned', async () => {
    const result = await handler(request('defer-50'), new azureFunctions.InvocationContext());
    assert.equal(result.status, 200);
    assert.equal(backgroundWork.pending, 0);
  });

  test('[server-t431] is left running past settleMs of .functions(...), so a slow one never holds the answer', async () => {
    const startedAt = Date.now();
    const result = await handler(request('defer-700'), new azureFunctions.InvocationContext());
    const tookMs = Date.now() - startedAt;
    assert.equal(result.status, 200);
    assert.ok(tookMs >= 250 && tookMs < 650, `took ${String(tookMs)} ms`);
    assert.equal(backgroundWork.pending, 1);
    await backgroundWork.settle();
  });

  test('[server-t728] never holds the answer of another call that deferred nothing', async () => {
    const slow = handler(request('defer-700'), new azureFunctions.InvocationContext());
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(backgroundWork.pending, 1);
    const startedAt = Date.now();
    const quick = await handler(request('hi'), new azureFunctions.InvocationContext());
    const tookMs = Date.now() - startedAt;
    assert.equal(quick.status, 200);
    assert.ok(tookMs < 150, `took ${String(tookMs)} ms`);
    assert.equal((await slow).status, 200);
    await backgroundWork.settle();
  });
});
