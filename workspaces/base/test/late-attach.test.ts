import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  type DeveloperError,
  Fqn,
  Injectable,
  isolated,
  OnBootstrap,
  OnReady,
  OnServe,
  Output,
  provider,
  testResets,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { Get } from '@leyyo/common-http';
import {
  Controller,
  httpServer,
  HttpServerHost,
  HttpServerProvider,
  MemoryHttpProvider,
} from '@leyyo/server';

@Fqn('test.late-attach.OrderController')
@Controller({ path: '/orders' })
class OrderController {
  @Get()
  @Output('number[]')
  list(): number[] {
    return [1];
  }
}

/** What the application's hooks of a test do; set by the test before the start. */
const steps = {
  bootstrap: (): void => undefined,
  before: (): void => undefined,
  after: (): void => undefined,
  serve: (): void => undefined,
};

/** An application class whose hooks run before the host mounts (the order is per class). */
@Injectable()
class EarlySetup {
  @OnBootstrap()
  bootstrap(): void {
    steps.bootstrap();
  }

  @OnReady({ before: [HttpServerHost] })
  before(): void {
    steps.before();
  }
}

/** An application class whose hooks run after the host mounted. */
@Injectable()
class LateSetup {
  @OnReady({ after: [HttpServerHost] })
  after(): void {
    steps.after();
  }

  @OnServe({ after: [HttpServerHost] })
  serve(): void {
    steps.serve();
  }
}

/** With a controller, so a start without a server in time fails (`leyyo.http.no-server`). */
const WITH_ROUTES = [HttpServerHost, OrderController, EarlySetup, LateSetup];
/** Without a controller: the host mounts nothing and the start passes without a server. */
const NO_ROUTES = [HttpServerHost, EarlySetup, LateSetup];

const orders = { method: 'GET', path: '/orders' } as const;

afterEach(async () => {
  vi.restoreAllMocks();
  await testResets.$testRun();
  httpServer.$testReset();
  provider.$testClear('http-server');
  provider.$testForgetPending();
  for (const key of Object.keys(steps) as (keyof typeof steps)[]) {
    steps[key] = () => undefined;
  }
});

describe('an HTTP server attached after the host mounted the routes (record-39)', () => {
  test('[server-t677] a server attached in a bootstrap hook is mounted and listens: the host mounts at ready and has no bootstrap hook to miss it', async () => {
    let memory: MemoryHttpProvider | undefined;
    let listened: { mock: { calls: unknown[] } } | undefined;
    steps.bootstrap = () => {
      memory = MemoryHttpProvider.create().attach();
      listened = vi.spyOn(memory, 'listen');
    };
    const lifecycle = testTool.lifecycle(WITH_ROUTES);
    await lifecycle.start();
    try {
      assert.equal(listened?.mock.calls.length, 1);
      assert.equal((await memory?.inject(orders))?.status, 200);
    } finally {
      await lifecycle.stop();
    }
  });

  test('[server-t678] a server attached in a ready hook ordered before the host is mounted and listens', async () => {
    let memory: MemoryHttpProvider | undefined;
    let listened: { mock: { calls: unknown[] } } | undefined;
    steps.before = () => {
      memory = MemoryHttpProvider.create().attach();
      listened = vi.spyOn(memory, 'listen');
    };
    const lifecycle = testTool.lifecycle(WITH_ROUTES);
    await lifecycle.start();
    try {
      assert.equal(listened?.mock.calls.length, 1);
      assert.equal((await memory?.inject(orders))?.status, 200);
    } finally {
      await lifecycle.stop();
    }
  });

  test('[server-t679] a server attached in a ready hook after the host is refused in its attach, and the start fails with that error', async () => {
    steps.after = () => {
      MemoryHttpProvider.create().attach();
    };
    const lifecycle = testTool.lifecycle(NO_ROUTES);
    const error = (await testTool.rejectionOf(lifecycle.start())) as DeveloperError;
    assert.equal(error.code, 'leyyo.http.late-server');
    testMatch.like(error.params, {
      server: 'memory',
      host: 'HttpServerHost',
      fix: testMatch.text(/bootstrap hook: MemoryHttpProvider\.create\(\)\.attach\(\)/),
    });
    assert.equal(lifecycle.state, 'failed');
    // The rollback ended the watch: the next application of the process is not refused.
    provider.$testClear('http-server');
    assert.equal(MemoryHttpProvider.create().attach().tech, 'memory');
  });

  test('[server-t680] a server attached in a serve hook or while the application runs is refused; it stays in the area, never mounted, never listening, never closed', async () => {
    let atServe: string | undefined;
    steps.serve = () => {
      atServe = testTool.codeOf(() => MemoryHttpProvider.create().attach());
      provider.$testClear('http-server');
    };
    const lifecycle = testTool.lifecycle(NO_ROUTES);
    await lifecycle.start();
    const listen = vi.spyOn(MemoryHttpProvider.prototype, 'listen');
    const close = vi.spyOn(MemoryHttpProvider.prototype, 'close');
    try {
      assert.equal(atServe, 'leyyo.http.late-server');
      assert.equal(
        testTool.codeOf(() => MemoryHttpProvider.create().attach()),
        'leyyo.http.late-server',
      );
      // As the core keeps a provider whose `onAttach` threw: the area holds it, so a second
      // attach is the core's refusal, and a route added now goes to a server that never listens.
      const kept = provider.find(HttpServerProvider);
      assert.ok(kept instanceof MemoryHttpProvider);
      assert.equal(
        testTool.codeOf(() => MemoryHttpProvider.create().attach()),
        'leyyo.core.provider.already-defined',
      );
      assert.equal(httpServer.routes.length, 0);
      assert.equal((await kept.inject(orders)).status, 404);
    } finally {
      await lifecycle.stop();
    }
    assert.equal(listen.mock.calls.length, 0);
    assert.equal(close.mock.calls.length, 0);
  });

  test('[server-t681] after the shutdown nothing is refused and nothing is mounted; a test reset ends the watch of an application never stopped', async () => {
    const lifecycle = testTool.lifecycle(NO_ROUTES);
    await lifecycle.start();
    await lifecycle.stop();
    const listen = vi.spyOn(MemoryHttpProvider.prototype, 'listen');
    const memory = MemoryHttpProvider.create().attach();
    assert.equal(listen.mock.calls.length, 0);
    assert.equal(httpServer.routes.length, 0);
    assert.equal((await memory.inject(orders)).status, 404);
    provider.$testClear('http-server');

    const left = testTool.lifecycle(NO_ROUTES);
    await left.start();
    assert.equal(
      testTool.codeOf(() => MemoryHttpProvider.create().attach()),
      'leyyo.http.late-server',
    );
    provider.$testClear('http-server');
    await testResets.$testRun();
    assert.equal(MemoryHttpProvider.create().attach().tech, 'memory');
  });

  test('[server-t682] the worker of an isolated controller mounts nothing and refuses nothing; with a server attached in time a second one is the refusal of the core', async () => {
    const worker = vi.spyOn(isolated, 'isWorker', 'get').mockReturnValue(true);
    const inWorker = testTool.lifecycle(NO_ROUTES);
    await inWorker.start();
    try {
      assert.equal(MemoryHttpProvider.create().attach().tech, 'memory');
    } finally {
      await inWorker.stop();
    }
    worker.mockRestore();
    provider.$testClear('http-server');

    MemoryHttpProvider.create().attach();
    const lifecycle = testTool.lifecycle(WITH_ROUTES);
    await lifecycle.start();
    try {
      // The area holds one server: the core refuses before the area is told.
      assert.equal(
        testTool.codeOf(() => MemoryHttpProvider.create().attach()),
        'leyyo.core.provider.already-defined',
      );
    } finally {
      await lifecycle.stop();
    }
  });
});
