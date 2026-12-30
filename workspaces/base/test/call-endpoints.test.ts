import { strict as assert } from 'node:assert';
import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { Output, callEndpointTool, hub, logger, provider } from '@leyyo/core';
import { MemoryHub } from '@leyyo/common-testing';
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
interface Report {
  readonly channel: string;
  readonly data: Record<string, unknown>;
}

/** Attaches a hub in memory; what it is told, as it comes. */
function central(): readonly Report[] {
  const memory = MemoryHub.create();
  hub.use(memory.transport());
  return memory.sent as readonly Report[];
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

  test('[server-t786] a route tells the handler that answers it, declared and read from the server alike; an added one has none', () => {
    const sent = central();
    MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    httpServer.mount({ controllers: [OrderController] });
    httpServer.addRoute({
      method: 'POST',
      path: '/orders-api/graphql',
      handle: () => Promise.resolve({ status: 200, headers: {}, body: 'ok' }),
    });
    const handlers = sent.map((s) => s.data['handler'] as string | undefined);
    assert.equal(handlers[0]?.startsWith('OrderController.'), true);
    assert.equal(handlers[1], undefined);
    assert.deepEqual(
      callEndpointTool.sourced('server').map((e) => e.handler),
      handlers,
    );
  });

  test('[server-t691] a hub attached after the mount learns the routes from the server, declared once, with no warning of early endpoints', async () => {
    const lines = logger.$testCapture();
    const memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    httpServer.mount({ controllers: [OrderController] });
    httpServer.addRoute({
      method: 'POST',
      path: '/orders-api/graphql',
      handle: () => Promise.resolve({ status: 200, headers: {}, body: 'ok' }),
    });
    assert.deepEqual(callEndpointTool.declared, []);
    const sent = central();
    assert.deepEqual(
      sent.map((s) => [s.channel, s.data['method'], s.data['target'], s.data['tech']]),
      [
        ['http.endpoint-declared', 'GET', '/orders-api/orders', 'memory'],
        ['http.endpoint-declared', 'POST', '/orders-api/graphql', 'memory'],
      ],
    );
    assert.equal(callEndpointTool.declared.length, 2);
    assert.deepEqual(
      lines.filter((l) => l.error?.code === 'leyyo.core.hub.endpoints.early'),
      [],
    );
    // A route mounted before the hub is observed at its first call after it.
    await memory.inject({ method: 'GET', path: '/orders-api/orders' });
    assert.deepEqual(sent.at(-1)?.channel, 'http.endpoint-observed');
    assert.equal(sent.length, 3);
  });

  test('[server-t692] the routes are read once, when the transport comes; a route mounted after it is declared at its mount, not read again', () => {
    MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [OrderController] });
    const read = vi.spyOn(httpServer, 'controllerRoutes', 'get');
    onTestFinished(() => {
      read.mockRestore();
    });
    const sent = central();
    assert.equal(read.mock.calls.length, 1);
    httpServer.addRoute({
      method: 'POST',
      path: '/graphql',
      handle: () => Promise.resolve({ status: 200, headers: {}, body: 'ok' }),
    });
    assert.equal(read.mock.calls.length, 1);
    assert.deepEqual(
      sent.map((s) => [s.channel, s.data['target']]),
      [
        ['http.endpoint-declared', '/orders'],
        ['http.endpoint-declared', '/graphql'],
      ],
    );
  });

  test('[server-t693] without a transport of the hub nothing is kept and the routes are never read, also when the hub starts', async () => {
    const lines = logger.$testCapture();
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [OrderController] });
    const read = vi.spyOn(httpServer, 'controllerRoutes', 'get');
    onTestFinished(() => {
      read.mockRestore();
    });
    await hub.start();
    await memory.inject({ method: 'GET', path: '/orders' });
    assert.deepEqual(callEndpointTool.declared, []);
    assert.equal(read.mock.calls.length, 0);
    assert.deepEqual(
      lines.filter((l) => l.error?.code === 'leyyo.core.hub.endpoints.early'),
      [],
    );
  });
});
