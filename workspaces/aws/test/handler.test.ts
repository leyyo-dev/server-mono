import { afterAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { lifecycle } from '@leyyo/core';
import { routesOf } from '@leyyo/common-http';
import type { HttpReply, HttpRequest } from '@leyyo/server';
import { AwsLambdaProvider, type AwsRestEvent } from '@leyyo/server-aws';
import { defineEchoController } from '@leyyo/server/testing';

// The fixture registers GET /echo?word=... when it is defined.
const EchoController = defineEchoController();

// The entry module of a function: attach, then export the handler (site card serverless).
// leyyo-sample-start: server#1
AwsLambdaProvider.create().http({ contextPath: 'orders-api' }).attach();

export const handler = AwsLambdaProvider.handler();
// leyyo-sample-end

const rest = (event: Partial<AwsRestEvent>): AwsRestEvent => ({
  httpMethod: 'GET',
  path: '/orders-api/echo',
  body: null,
  isBase64Encoded: false,
  ...event,
});

afterAll(async () => {
  await lifecycle.stop();
});

describe('the Lambda handler', () => {
  test('[server-t74] starts the application on the first call only, then answers REST API events', async () => {
    const start = vi.spyOn(lifecycle, 'start');
    const [first, second] = await Promise.all([
      handler(rest({ queryStringParameters: { word: 'a' } }), { awsRequestId: 'req-1' }),
      handler(rest({ queryStringParameters: { word: 'b' } }), { awsRequestId: 'req-2' }),
    ]);
    assert.equal(lifecycle.state, 'running');
    assert.equal(start.mock.calls.length, 1);
    await handler(rest({ queryStringParameters: { word: 'c' } }));
    assert.equal(start.mock.calls.length, 1);
    testMatch.like(first, { statusCode: 200, isBase64Encoded: false });
    testMatch.like(JSON.parse(first.body), { word: 'a' });
    testMatch.like(first.headers, { 'Correlation-Id': 'req-1' });
    testMatch.like(second.headers, { 'Correlation-Id': 'req-2' });
    assert.equal(routesOf(EchoController)[0]?.method, 'GET');
  });

  test('[server-t75] answers ALB events with a status text, decoded query and multi-value headers', async () => {
    const result = await handler(
      rest({
        multiValueQueryStringParameters: { word: ['caf%C3%A9'] },
        multiValueHeaders: { 'correlation-id': ['alb-1'] },
        requestContext: { elb: { targetGroupArn: 'arn:aws:elasticloadbalancing:x' } },
      }),
    );
    assert.equal(result.statusDescription, '200 OK');
    testMatch.same(result.multiValueHeaders?.['Correlation-Id'], ['alb-1']);
    testMatch.like(JSON.parse(result.body), { word: 'café' });
    const missing = await handler(
      rest({ path: '/orders-api/nothing', requestContext: { elb: { targetGroupArn: 'x' } } }),
    );
    testMatch.like(missing, { statusCode: 404, statusDescription: '404 Not Found' });
  });

  test('[server-t76] sends each cookie on its own: multi-value headers for REST and ALB, the last one without them', async () => {
    const restResult = await handler(rest({ queryStringParameters: { word: 'cookies' } }));
    assert.equal(restResult.headers, undefined);
    testMatch.same(restResult.multiValueHeaders?.['Set-Cookie'], ['a=1', 'b=2']);
    testMatch.same(restResult.multiValueHeaders?.['Content-Type'], [
      'application/json; charset=utf-8',
    ]);
    const alb = { elb: { targetGroupArn: 'x' } };
    const multi = await handler(
      rest({
        multiValueQueryStringParameters: { word: ['cookies'] },
        multiValueHeaders: {},
        requestContext: alb,
      }),
    );
    testMatch.same(multi.multiValueHeaders?.['Set-Cookie'], ['a=1', 'b=2']);
    const single = await handler(
      rest({ queryStringParameters: { word: 'cookies' }, requestContext: alb }),
    );
    assert.equal(single.headers?.['Set-Cookie'], 'b=2');
  });

  test('[server-t77] an ALB query with malformed percent-encoding is 400, not 500', async () => {
    const result = await handler(
      rest({
        queryStringParameters: { word: '%E0%A4%A' },
        requestContext: { elb: { targetGroupArn: 'x' } },
      }),
    );
    testMatch.like(result, { statusCode: 400 });
    testMatch.like(JSON.parse(result.body), { name: 'leyyo.http.InvalidPathError' });
  });

  test("[server-t390] the peer is API Gateway's sourceIp, or the address an ALB appends, never a client's X-Forwarded-For", async () => {
    const proto = AwsLambdaProvider.prototype as unknown as {
      dispatch(request: HttpRequest): Promise<HttpReply>;
    };
    const dispatch = vi.spyOn(proto, 'dispatch');
    const headers = { 'x-forwarded-for': '6.6.6.6, 198.51.100.7' };
    await handler(
      rest({
        queryStringParameters: { word: 'a' },
        headers,
        requestContext: { identity: { sourceIp: '203.0.113.9' } },
      }),
    );
    await handler(
      rest({
        queryStringParameters: { word: 'a' },
        headers,
        requestContext: { elb: { targetGroupArn: 'x' } },
      }),
    );
    const peers = dispatch.mock.calls.map(([request]) => request.peer);
    dispatch.mockRestore();
    assert.deepEqual(peers, ['203.0.113.9', '198.51.100.7']);
  });

  test('[server-t761] a header named like a property of every object keeps its own value; __proto__ never arrives', async () => {
    const proto = AwsLambdaProvider.prototype as unknown as {
      dispatch(request: HttpRequest): Promise<HttpReply>;
    };
    const dispatch = vi.spyOn(proto, 'dispatch');
    const query = { queryStringParameters: { word: 'a' } };
    const headers = JSON.parse('{"constructor":"x","__proto__":"y"}') as Record<string, string>;
    await handler(rest({ ...query, headers }));
    await handler(rest({ ...query, multiValueHeaders: { constructor: ['x', 'z'] } }));
    const seen = dispatch.mock.calls.map(([request]) => Object.entries(request.headers));
    dispatch.mockRestore();
    testMatch.same(seen, [[['constructor', 'x']], [['constructor', 'x, z']]]);
  });
});
