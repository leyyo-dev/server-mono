import { afterAll, describe, expect, it, vi } from 'vitest';
import type * as AzureModule from '@azure/functions';
import { Field, Input, lifecycle, Output } from '@leyyo/core';
import { Get, Query } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { AzureFunctionsProvider, azureFunctions } from '@leyyo/server-azure';

const appHttp = vi.hoisted(() => vi.fn());

vi.mock('@azure/functions', async (original) => {
  const actual = await original<typeof AzureModule>();
  return { ...actual, app: { ...actual.app, http: appHttp } };
});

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

// The entry module of a function app: attach, then register.
AzureFunctionsProvider.create().http({ contextPath: 'fn' }).attach();
AzureFunctionsProvider.register();

const registered = appHttp.mock.calls as [string, Record<string, unknown>][];

const request = (path: string, headers: Record<string, string> = {}) =>
  new azureFunctions.HttpRequest({
    method: 'GET',
    // `routePrefix` of host.json moves the URL; the path comes from the catch-all parameter.
    url: `https://app.azurewebsites.net/api/${path}`,
    headers,
    params: { path: path.split('?', 1)[0] ?? '' },
  });

afterAll(async () => {
  await lifecycle.stop();
});

describe('[2.1] the Azure function', () => {
  it('[2.1.1] registers one anonymous function for every method and path', () => {
    expect(registered).toHaveLength(1);
    expect(registered[0]?.[0]).toBe('leyyo-http');
    expect(registered[0]?.[1]).toMatchObject({ route: '{*path}', authLevel: 'anonymous' });
    expect(registered[0]?.[1]['methods']).toContain('OPTIONS');
    expect(EchoController.name).toBe('EchoController');
  });

  it('[2.1.2] starts the application on the first call only; the invocation id correlates', async () => {
    const handler = registered[0]?.[1]['handler'] as ReturnType<
      typeof AzureFunctionsProvider.handler
    >;
    const start = vi.spyOn(lifecycle, 'start');
    const [first, second] = await Promise.all([
      handler(
        request('fn/echo?word=a'),
        new azureFunctions.InvocationContext({ invocationId: 'i-1' }),
      ),
      handler(
        request('fn/echo?word=b', { 'Correlation-Id': 'given-1' }),
        new azureFunctions.InvocationContext({ invocationId: 'i-2' }),
      ),
    ]);
    expect(lifecycle.state).toBe('running');
    expect(start).toHaveBeenCalledTimes(1);
    expect(first).toMatchObject({ status: 200, headers: { 'Correlation-Id': 'i-1' } });
    expect(JSON.parse(first.body as string)).toEqual({ word: 'a' });
    expect(second.headers).toMatchObject({ 'Correlation-Id': 'given-1' });
  });
});
