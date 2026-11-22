import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import { Output, callEndpointTool, hub, provider, type HookTransport } from '@leyyo/core';
import { Get } from '@leyyo/common-http';
import { Controller, httpServer, MemoryHttpProvider } from '@leyyo/server';

@Controller({ path: '/orders' })
class OrderController {
  @Get()
  @Output('number[]')
  list(): number[] {
    return [1];
  }
}

/** The reports the hub sends. */
function central(): { channel: string; data: Record<string, unknown> }[] {
  const sent: { channel: string; data: Record<string, unknown> }[] = [];
  const transport: HookTransport = {
    send: (channel, data) => {
      sent.push({ channel, data: data as Record<string, unknown> });
      return Promise.resolve();
    },
    request: () => Promise.resolve(undefined as never),
    consume: () => Promise.resolve(() => Promise.resolve()),
  };
  hub.use(transport);
  return sent;
}

afterEach(async () => {
  await hub.stop();
  hub.$testReset();
  callEndpointTool.$testReset();
  httpServer.$testReset();
  provider.$testClear('http-server');
});

describe('call endpoints', () => {
  test('[server-t125] a mounted route is declared, and observed at its first call only', async () => {
    const sent = central();
    const memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    httpServer.mount({ controllers: [OrderController] });
    assert.deepEqual(
      sent.map((s) => s.channel),
      ['http.endpoint-declared'],
    );
    const [declared] = sent;
    assert.ok(declared);
    assert.equal(declared.data['target'], '/orders-api/orders');
    assert.equal(declared.data['method'], 'GET');
    assert.equal(declared.data['role'], 'server');
    assert.equal(declared.data['tech'], 'memory');
    await memory.inject({ method: 'GET', path: '/orders-api/orders' });
    await memory.inject({ method: 'GET', path: '/orders-api/orders' });
    assert.deepEqual(
      sent.map((s) => s.channel),
      ['http.endpoint-declared', 'http.endpoint-observed'],
    );
  });

  test('[server-t126] a route added with addRoute is reported the same way', async () => {
    const sent = central();
    const memory = MemoryHttpProvider.create().attach();
    httpServer.addRoute({
      method: 'POST',
      path: '/graphql',
      handle: () => Promise.resolve({ status: 200, headers: {}, body: 'ok' }),
    });
    assert.equal((await memory.inject({ method: 'POST', path: '/graphql' })).body, 'ok');
    assert.deepEqual(
      sent.map((s) => [s.channel, s.data['target']]),
      [
        ['http.endpoint-declared', '/graphql'],
        ['http.endpoint-observed', '/graphql'],
      ],
    );
  });
});
