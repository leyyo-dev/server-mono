import { afterEach, beforeEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  asl,
  catalog,
  config,
  findByFqn,
  isolated,
  lazyRecords,
  logger,
  provider,
  testResets,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { httpServer } from '@leyyo/server';
import { memoryServer } from './fixtures.ts';

const FQN = 'server-test.IsolatedReportController';
const URL_OF = new URL('./fixtures-isolated/report.controller.ts', import.meta.url).href;
const DATA = {
  options: { path: '/reports' },
  routes: [
    { member: 'one', method: 'GET', path: '/reports/:id', version: 1 },
    { member: 'wait', method: 'GET', path: '/reports/slow/wait', version: 1 },
  ],
};

beforeEach(() => {
  // Workers of the tests load the TypeScript sources of the packages, as the test process does.
  isolated.$testUseExecArgv(['--conditions=@leyyo/server-mono', '--import', 'tsx']);
});

afterEach(async () => {
  config.$testReset();
  httpServer.$testReset();
  provider.$testClear('http-server');
  catalog.$testReset();
  logger.$testReset();
  await testResets.$testRun();
});

/** The record `leyyo extract` writes for the controller; `loads` counts imports on this thread. */
const register = (data: Record<string, unknown> = DATA): { loads: number } => {
  const counter = { loads: 0 };
  lazyRecords.register({
    fqn: FQN,
    kind: 'controller',
    file: 'test/fixtures-isolated/report.controller.ts',
    data,
    hash: lazyRecords.hashOf('controller', data),
    load: () => {
      counter.loads++;
      return Promise.resolve();
    },
    url: URL_OF,
    isolated: true,
  });
  return counter;
};

describe('a controller of @Lazy() @Isolated()', { timeout: 60_000 }, () => {
  test('[server-t454] answers each call in a worker of its own, never loading the class here', async () => {
    const counter = register();
    const memory = memoryServer([]);
    const lines = logger.$testCapture();
    const reply = await memory.inject({
      method: 'GET',
      path: '/orders-api/reports/r-1',
      headers: { 'correlation-id': 'corr-isolated-1' },
    });
    testMatch.like(reply, {
      status: 200,
      body: { id: 'r-1', isWorker: true, correlationId: 'corr-isolated-1' },
    });
    // The class is the worker's: this thread neither imported its module nor knows its FQN.
    assert.equal(counter.loads, 0);
    assert.equal(findByFqn(FQN), undefined);
    // The worker ends after its answer.
    await testTool.until(() => isolated.running === 0, { timeoutMs: 20_000 });
    // The worker mounted the route with its checks; its lines are written here.
    assert.ok(lines.some((l) => l.error?.code === 'leyyo.server.route.unsecured'));
    // Never loaded on the main thread, also not by the load of every lazy controller.
    testMatch.same(await httpServer.loadLazy(), { loaded: [], failed: [] });
  });

  test('[server-t455] an error of the handler is answered as its class from the worker', async () => {
    register();
    const memory = memoryServer([]);
    const reply = await memory.inject({ method: 'GET', path: '/orders-api/reports/missing' });
    testMatch.like(reply, { status: 404, body: { name: 'leyyo.core.NotFoundError' } });
  });

  test('[server-t456] the abort of the client reaches the signal of the worker and ends the call', async () => {
    register();
    memoryServer([]);
    const lines = logger.$testCapture();
    const controller = new AbortController();
    const replied = asl.run('cron', () =>
      httpServer.dispatch({
        method: 'GET',
        path: '/orders-api/reports/slow/wait',
        query: {},
        headers: {},
        body: undefined,
        files: {},
        signal: controller.signal,
      }),
    );
    // The worker runs before its handler listens: an earlier abort would reach nobody.
    await testTool.until(() => lines.some((l) => l.message === 'wait listens'), {
      timeoutMs: 20_000,
    });
    assert.equal(isolated.running, 1);
    controller.abort();
    const reply = await replied;
    // The client is gone; the answer is a hidden 500 nobody reads.
    testMatch.like(reply, { status: 500 });
    // The handler saw the abort in its worker, and the worker ended.
    await testTool.until(() => lines.some((l) => l.message === 'wait aborted'), {
      timeoutMs: 20_000,
    });
    await testTool.until(() => isolated.running === 0, { timeoutMs: 20_000 });
  });

  test('[server-t457] refuses an @EventStream route of an isolated controller at start', () => {
    register({
      options: {},
      routes: [{ member: 'feed', method: 'GET', path: '/feed', version: 1, isEventStream: true }],
    });
    assert.throws(
      () => memoryServer([]),
      testMatch.error({ code: 'leyyo.http.isolated-event-stream' }),
    );
  });
});
