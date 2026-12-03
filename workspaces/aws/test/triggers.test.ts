// Events that are not HTTP go to the triggers of the handler (server-464).
import { afterAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { lifecycle } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { AwsLambdaProvider, type AwsLambdaTrigger } from '@leyyo/server-aws';
import { defineEchoController } from '@leyyo/server/testing';

defineEchoController();
AwsLambdaProvider.create().http({ contextPath: 'fn' }).attach();

/** A trigger of events with `source: 'test'`, answering what it got. */
const trigger: AwsLambdaTrigger = {
  matches: (event) =>
    typeof event === 'object' &&
    event !== null &&
    (event as { source?: unknown }).source === 'test',
  handle: (event) => Promise.resolve({ handled: event }),
};
const handler = AwsLambdaProvider.handler({ triggers: [trigger] });

afterAll(async () => {
  await lifecycle.stop();
});

describe('the triggers of the Lambda handler', () => {
  test('[server-t473] HTTP events are answered, others go to the trigger that takes them, the rest fail', async () => {
    const http = (await handler({
      httpMethod: 'GET',
      path: '/fn/echo',
      queryStringParameters: { word: 'hi' },
      body: null,
    })) as { statusCode: number };
    assert.equal(http.statusCode, 200);
    testMatch.same(await handler({ source: 'test', id: 1 }), {
      handled: { source: 'test', id: 1 },
    });
    assert.equal(
      await testTool.rejectionCodeOf(handler({ source: 'other' })),
      'leyyo.http.aws.unknown-event',
    );
  });
});
