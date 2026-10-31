import { afterAll, describe, expect, it, vi } from 'vitest';
import { Field, Input, lifecycle, Output } from '@leyyo/core';
import { Get, Query, routesOf } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { AwsLambdaProvider, type AwsRestEvent } from '@leyyo/server-aws';

class EchoQuery {
  @Query() @Field('text') word!: string;
}

class EchoDto {
  @Field('text') word!: string;
}

@Controller({ path: '/echo' })
class EchoController {
  @Get()
  @Input(EchoQuery)
  @Output(EchoDto)
  echo(input: EchoQuery): EchoDto {
    return Object.assign(new EchoDto(), { word: input.word });
  }
}

// The entry module of a function: attach, then export the handler.
AwsLambdaProvider.create().http({ contextPath: 'fn' }).attach();
const handler = AwsLambdaProvider.handler();

const rest = (event: Partial<AwsRestEvent>): AwsRestEvent => ({
  httpMethod: 'GET',
  path: '/fn/echo',
  body: null,
  isBase64Encoded: false,
  ...event,
});

afterAll(async () => {
  await lifecycle.stop();
});

describe('[2.1] the Lambda handler', () => {
  it('[2.1.1] starts the application on the first call only, then answers REST API events', async () => {
    const start = vi.spyOn(lifecycle, 'start');
    const [first, second] = await Promise.all([
      handler(rest({ queryStringParameters: { word: 'a' } }), { awsRequestId: 'req-1' }),
      handler(rest({ queryStringParameters: { word: 'b' } }), { awsRequestId: 'req-2' }),
    ]);
    expect(lifecycle.state).toBe('running');
    expect(start).toHaveBeenCalledTimes(1);
    await handler(rest({ queryStringParameters: { word: 'c' } }));
    expect(start).toHaveBeenCalledTimes(1);
    expect(first).toMatchObject({ statusCode: 200, isBase64Encoded: false });
    expect(JSON.parse(first.body)).toMatchObject({ word: 'a' });
    expect(first.headers).toMatchObject({ 'Correlation-Id': 'req-1' });
    expect(second.headers).toMatchObject({ 'Correlation-Id': 'req-2' });
    expect(routesOf(EchoController)[0]?.method).toBe('GET');
  });

  it('[2.1.2] answers ALB events with a status text, decoded query and multi-value headers', async () => {
    const result = await handler(
      rest({
        multiValueQueryStringParameters: { word: ['caf%C3%A9'] },
        multiValueHeaders: { 'correlation-id': ['alb-1'] },
        requestContext: { elb: { targetGroupArn: 'arn:aws:elasticloadbalancing:x' } },
      }),
    );
    expect(result.statusDescription).toBe('200 OK');
    expect(result.multiValueHeaders?.['Correlation-Id']).toEqual(['alb-1']);
    expect(JSON.parse(result.body)).toMatchObject({ word: 'café' });
    const missing = await handler(
      rest({ path: '/fn/nothing', requestContext: { elb: { targetGroupArn: 'x' } } }),
    );
    expect(missing).toMatchObject({ statusCode: 404, statusDescription: '404 Not Found' });
  });
});
