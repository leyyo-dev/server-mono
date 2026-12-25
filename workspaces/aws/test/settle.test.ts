import { afterAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { backgroundWork, lifecycle, provider } from '@leyyo/core';
import { AwsLambdaProvider, type AwsRestEvent } from '@leyyo/server-aws';
import { defineEchoController } from '@leyyo/server/testing';

// The fixture's word `defer-<ms>` leaves work of that many milliseconds after the answer.
defineEchoController();
// Read when the first call starts the application.
vi.stubEnv('SERVER_AWS_SETTLE_MS', '300');

AwsLambdaProvider.create().http({ contextPath: 'fn' }).attach();
const handler = AwsLambdaProvider.handler();

const event = (word: string): AwsRestEvent => ({
  httpMethod: 'GET',
  path: '/fn/echo',
  queryStringParameters: { word },
  body: null,
  isBase64Encoded: false,
});

afterAll(async () => {
  await backgroundWork.settle();
  await lifecycle.stop();
  vi.unstubAllEnvs();
});

describe('the work a Lambda call defers', () => {
  test('[server-t427] is waited for before Lambda gets the answer, as it freezes the environment after it', async () => {
    const result = await handler(event('defer-50'));
    assert.equal(result.statusCode, 200);
    assert.equal(backgroundWork.pending, 0);
    assert.equal(provider.get(AwsLambdaProvider).settleMs, 300);
  });

  test('[server-t428] is left running past SERVER_AWS_SETTLE_MS, so a slow one never holds the answer', async () => {
    const startedAt = Date.now();
    const result = await handler(event('defer-700'));
    const tookMs = Date.now() - startedAt;
    assert.equal(result.statusCode, 200);
    assert.ok(tookMs >= 250 && tookMs < 650, `took ${String(tookMs)} ms`);
    assert.equal(backgroundWork.pending, 1);
    await backgroundWork.settle();
  });

  test('[server-t429] is never waited for past the time the invocation has left', async () => {
    const startedAt = Date.now();
    const result = await handler(event('defer-700'), {
      awsRequestId: 'req-1',
      getRemainingTimeInMillis: () => 150,
    });
    const tookMs = Date.now() - startedAt;
    assert.equal(result.statusCode, 200);
    // 150 ms left, 100 of them kept for the answer: 50 ms of waiting.
    assert.ok(tookMs < 250, `took ${String(tookMs)} ms`);
    assert.equal(backgroundWork.pending, 1);
    await backgroundWork.settle();
  });

  test('[server-t731] never holds the answer of another call that deferred nothing', async () => {
    const slow = handler(event('defer-700'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(backgroundWork.pending, 1);
    const startedAt = Date.now();
    const quick = await handler(event('hi'));
    const tookMs = Date.now() - startedAt;
    assert.equal(quick.statusCode, 200);
    assert.ok(tookMs < 150, `took ${String(tookMs)} ms`);
    assert.equal((await slow).statusCode, 200);
    await backgroundWork.settle();
  });
});
