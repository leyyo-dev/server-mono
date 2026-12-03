import { afterAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import type * as AzureModule from '@azure/functions';
import { lifecycle, Output } from '@leyyo/core';
import { Post } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { AzureFunctionsProvider, azureFunctions } from '@leyyo/server-azure';
import { defineEchoController } from '@leyyo/server/testing';

const appHttp = vi.hoisted(() => vi.fn());

vi.mock('@azure/functions', async (original) => {
  const actual = await original<typeof AzureModule>();
  return { ...actual, app: { ...actual.app, http: appHttp } };
});

// The fixture registers GET /echo?word=... when it is defined.
const EchoController = defineEchoController();

/** A route with a body: the body of a request is read once its route is known. */
@Controller({ path: '/notes' })
class NoteController {
  @Post()
  @Output('number')
  create(): number {
    return 1;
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

describe('the Azure function', () => {
  test('[server-t78] registers one anonymous function for every method and path', () => {
    assert.equal(registered.length, 1);
    assert.equal(registered[0]?.[0], 'leyyo-http');
    testMatch.like(registered[0][1], { route: '{*path}', authLevel: 'anonymous' });
    assert.ok((registered[0][1]['methods'] as unknown[]).includes('OPTIONS'));
    assert.equal(EchoController.name, 'EchoController');
    assert.equal(NoteController.name, 'NoteController');
  });

  test('[server-t79] starts the application on the first call only; the invocation id correlates', async () => {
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
    assert.equal(lifecycle.state, 'running');
    assert.equal(start.mock.calls.length, 1);
    testMatch.like(first, { status: 200, headers: { 'Correlation-Id': 'i-1' } });
    testMatch.same(JSON.parse(first.body as string), { word: 'a' });
    testMatch.like(second.headers, { 'Correlation-Id': 'given-1' });
  });

  test('[server-t80] a body over the limit is refused as it is read, never read whole first', async () => {
    const big = new azureFunctions.HttpRequest({
      method: 'POST',
      url: 'https://app.azurewebsites.net/api/fn/notes',
      headers: { 'content-type': 'application/json' },
      params: { path: 'fn/notes' },
      body: { bytes: new Uint8Array(1_048_577) },
    });
    const arrayBuffer = vi.spyOn(big, 'arrayBuffer');
    const handler = registered[0]?.[1]['handler'] as ReturnType<
      typeof AzureFunctionsProvider.handler
    >;
    const answer = await handler(
      big,
      new azureFunctions.InvocationContext({ invocationId: 'i-3' }),
    );
    assert.equal(answer.status, 413);
    assert.equal(arrayBuffer.mock.calls.length, 0);
  });
});
