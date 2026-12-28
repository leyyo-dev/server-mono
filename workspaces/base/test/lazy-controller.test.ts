import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  callEndpointTool,
  catalog,
  config,
  Deprecated,
  developerTodos,
  developerWarnings,
  Field,
  findByFqn,
  Fqn,
  Input,
  Lazy,
  lazyRecords,
  logger,
  Output,
  provider,
  testResets,
  type AnyClass,
  type LazyRecord,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { Get, Query } from '@leyyo/common-http';
import { Controller, httpServer } from '@leyyo/server';
import { memoryServer, OrderIdDto } from './fixtures.ts';

afterEach(async () => {
  config.$testReset();
  httpServer.$testReset();
  provider.$testClear('http-server');
  catalog.$testReset();
  developerWarnings.$testReset();
  logger.$testReset();
  await testResets.$testRun();
});

/** An input that reads no path parameter: a route of `/:orderId` with it cannot work. */
class SearchDto {
  @Query()
  @Field('leyyo.core.PlainText | undefined')
  q?: string;
}

/** The class of a `@Lazy()` controller under an FQN and a base path, as its module defines it. */
const defineOrders = (fqn: string, base: string): AnyClass => {
  @Fqn(fqn)
  @Lazy()
  @Controller({ path: base })
  class OrderController {
    @Get()
    @Output('string')
    list(): string {
      return 'orders';
    }

    @Get('/:orderId')
    @Input(OrderIdDto)
    @Output('string')
    one(input: OrderIdDto): string {
      return `order ${String(input.orderId)}`;
    }
  }
  return OrderController;
};

/** A deprecated `@Lazy()` controller whose `/:orderId` route is deprecated with days of its own. */
const defineDeprecated = (fqn: string, base: string): AnyClass => {
  @Fqn(fqn)
  @Deprecated({ since: '2.4', removeIn: '3.0', deprecatedAt: '2026-12-01' })
  @Lazy()
  @Controller({ path: base })
  class OrderController {
    @Get()
    @Output('string')
    list(): string {
      return 'orders';
    }

    @Get('/:orderId')
    @Deprecated({ since: '2.5', removeIn: '3.0', use: '/v2/orders', sunset: '2027-06-01' })
    @Input(OrderIdDto)
    @Output('string')
    one(input: OrderIdDto): string {
      return `order ${String(input.orderId)}`;
    }
  }
  return OrderController;
};

/** A lazy controller whose `/:orderId` route reads no path parameter: closed once it is loaded. */
const defineBroken = (fqn: string, base: string): AnyClass => {
  @Fqn(fqn)
  @Lazy()
  @Controller({ path: base })
  class SearchController {
    @Get()
    @Output('string')
    list(): string {
      return 'orders';
    }

    @Get('/:orderId')
    @Input(SearchDto)
    @Output('string')
    one(input: SearchDto): string {
      return `search ${input.q ?? ''}`;
    }
  }
  return SearchController;
};

/** The `data` of the record of `defineOrders(fqn, base)`, as `leyyo extract` writes it. */
const dataOf = (base: string): LazyRecord['data'] => ({
  options: { path: base },
  routes: [
    { member: 'list', method: 'GET', path: base, version: 1 },
    { member: 'one', method: 'GET', path: `${base}/:orderId`, version: 1 },
  ],
});

interface RecordedController {
  readonly fqn: string;
  /** How many times its file was imported. */
  loads: number;
}

let sequence = 0;

/**
 * Registers the record of a lazy controller, as `src/leyyo/gen/lazy.ts` does: `recorded` is the
 * base path `leyyo extract` read, `declared` the one of the class when its file loads (they differ for
 * a stale record); `failures` loads fail first. Every call gives a new FQN: the catalog and the
 * registry are global.
 */
const recordedController = (
  options: {
    readonly recorded?: string;
    readonly declared?: string;
    readonly failures?: number;
    readonly define?: (fqn: string, base: string) => AnyClass;
  } = {},
): RecordedController => {
  sequence++;
  const {
    recorded = '/orders',
    declared = recorded,
    failures = 0,
    define = defineOrders,
  } = options;
  const fqn = `test.lazy-controller.Order${String(sequence)}Controller`;
  const controller: RecordedController = { fqn, loads: 0 };
  let isDefined = false;
  const data = dataOf(recorded);
  lazyRecords.register({
    fqn,
    kind: 'controller',
    file: `src/order-${String(sequence)}.controller.ts`,
    data,
    hash: lazyRecords.hashOf('controller', data),
    load: async () => {
      controller.loads++;
      await testTool.settle(5);
      if (controller.loads <= failures) {
        // Stands in for a module that fails at its top level.
        throw new Error('the module of the controller failed');
      }
      // A module evaluates once.
      if (!isDefined) {
        define(fqn, declared);
        isDefined = true;
      }
    },
  });
  return controller;
};

/** The keys and params of the developer warnings from now on, until the test ends. */
const warnings = (): (() => { key: string; params: Record<string, unknown> }[]) => {
  const warned = vi.spyOn(developerWarnings, 'warn');
  onTestFinished(() => {
    warned.mockRestore();
  });
  return () => warned.mock.calls.map((c) => ({ key: c[0], params: c[2] ?? {} }));
};

/** The stale-record warnings about the FQN among the captured lines. */
const staleOf = (lines: ReturnType<typeof logger.$testCapture>, fqn: string): number =>
  lines.filter(
    (l) => l.error?.code === 'leyyo.core.lazy.stale.record' && l.error.params?.['fqn'] === fqn,
  ).length;

describe('a controller of @Lazy()', () => {
  test('[server-t411] mounts its routes from its record at start, importing nothing; the first calls load its file once and are answered', async () => {
    const lines = logger.$testCapture();
    const declared = vi.spyOn(callEndpointTool, 'declare');
    onTestFinished(() => {
      declared.mockRestore();
    });
    const controller = recordedController();
    const memory = memoryServer([]);
    assert.equal(controller.loads, 0);
    testMatch.same(httpServer.routes, [
      { method: 'GET', path: '/orders-api/orders' },
      { method: 'GET', path: '/orders-api/orders/:orderId' },
    ]);
    // Reported on the hub at start, as a route of a controller loaded then.
    testMatch.same(
      declared.mock.calls.map((c) => `${String(c[0].method)} ${c[0].target}`),
      ['GET /orders-api/orders', 'GET /orders-api/orders/:orderId'],
    );
    // Known by the FQN of its controller until it loads, so a signed link can name it.
    testMatch.same(
      httpServer.controllerRoutes.map((r) => [r.owner, r.fqn, r.member]),
      [
        [undefined, controller.fqn, 'list'],
        [undefined, controller.fqn, 'one'],
      ],
    );

    const replies = await Promise.all(
      [1, 2, 3].map((id) =>
        memory.inject({ method: 'GET', path: `/orders-api/orders/${String(id)}` }),
      ),
    );
    testMatch.same(
      replies.map((r) => [r.status, r.body]),
      [
        [200, 'order 1'],
        [200, 'order 2'],
        [200, 'order 3'],
      ],
    );
    testMatch.like(await memory.inject({ method: 'GET', path: '/orders-api/orders' }), {
      status: 200,
      body: 'orders',
    });
    // Concurrent first calls share one load; the other route of the class needs none.
    assert.equal(controller.loads, 1);
    assert.equal(lines.filter((l) => l.message === 'lazy controller loaded').length, 1);
    assert.equal(staleOf(lines, controller.fqn), 0);
    assert.equal(
      httpServer.controllerRoutes.every((r) => r.owner === findByFqn(controller.fqn)),
      true,
    );
  });

  test('[server-t412] a load that fails answers that call with the hidden 500; the next call loads again', async () => {
    const lines = logger.$testCapture();
    const controller = recordedController({ failures: 1 });
    const memory = memoryServer([]);
    testMatch.like(await memory.inject({ method: 'GET', path: '/orders-api/orders/5' }), {
      status: 500,
      body: { name: 'leyyo.core.InternalError' },
    });
    const failed = lines.filter((l) => l.message === 'a lazy controller could not be loaded');
    assert.equal(failed.length, 1);
    assert.equal(failed[0]?.error?.code, 'leyyo.http.lazy-load-failed');
    testMatch.like(await memory.inject({ method: 'GET', path: '/orders-api/orders/5' }), {
      status: 200,
      body: 'order 5',
    });
    assert.equal(controller.loads, 2);
  });

  test('[server-t413] a stale record warns at the first load and a route its class no longer serves answers 500; a class loaded at start is mounted from its class and compared', async () => {
    const lines = logger.$testCapture();
    // `leyyo extract` was not run after the base path of the class changed.
    const stale = recordedController({ recorded: '/orders', declared: '/sales' });
    const memory = memoryServer([]);
    testMatch.like(await memory.inject({ method: 'GET', path: '/orders-api/orders/1' }), {
      status: 500,
      body: { name: 'leyyo.core.InternalError' },
    });
    assert.equal(staleOf(lines, stale.fqn), 1);
    assert.ok(
      lines.some(
        (l) =>
          l.message === 'a lazy controller could not be loaded' &&
          l.error?.code === 'leyyo.http.lazy-route-missing',
      ),
    );
    assert.equal(stale.loads, 1);

    // Loaded at start (`LEYYO_LAZY=off`, or imported by other code): mounted from its class, with
    // its own path, and its record compared with it there.
    httpServer.$testReset();
    provider.$testClear('http-server');
    catalog.$testReset();
    const loaded = recordedController({ recorded: '/recorded', declared: '/declared' });
    await catalog.resolve(loaded.fqn);
    const cls = findByFqn(loaded.fqn) as AnyClass;
    const again = memoryServer([cls]);
    assert.equal(staleOf(lines, loaded.fqn), 1);
    testMatch.same(
      httpServer.routes.map((r) => r.path),
      ['/orders-api/declared', '/orders-api/declared/:orderId'],
    );
    testMatch.same(
      httpServer.controllerRoutes.map((r) => [r.owner, r.fqn]),
      [
        [cls, undefined],
        [cls, undefined],
      ],
    );
    testMatch.like(await again.inject({ method: 'GET', path: '/orders-api/declared/4' }), {
      status: 200,
      body: 'order 4',
    });
    assert.equal(loaded.loads, 1);
  });

  test('[server-t414] the checks of a route that need its class run at its first call; conflicts and reserved paths are found at start from the record', async () => {
    const warned = warnings();
    const written = vi.spyOn(developerTodos, 'write').mockImplementation(() => undefined);
    onTestFinished(() => {
      written.mockRestore();
    });
    // A route that cannot work (no field reads :orderId) is found once its class loads.
    const broken = recordedController({ define: defineBroken });
    const memory = memoryServer([]);
    assert.equal(
      warned().some((w) => w.key === 'leyyo.server.route.param.unread'),
      false,
    );
    testMatch.like(await memory.inject({ method: 'GET', path: '/orders-api/orders/3' }), {
      status: 500,
      body: { name: 'leyyo.core.InternalError' },
    });
    testMatch.like(warned().find((w) => w.key === 'leyyo.server.route.param.unread')?.params, {
      route: 'GET /orders-api/orders/:orderId',
    });
    assert.equal((await memory.inject({ method: 'GET', path: '/orders-api/orders' })).status, 200);
    assert.equal(broken.loads, 1);

    // In production a route without security is closed, once its class shows it has none.
    httpServer.$testReset();
    provider.$testClear('http-server');
    config.load({ sources: [testTool.source({ DEPLOY_ENV: 'production' })] });
    const unsecured = recordedController({ recorded: '/open' });
    const production = memoryServer([]);
    assert.equal(
      warned().some(
        (w) =>
          w.key === 'leyyo.server.route.unsecured' && w.params['route'] === 'GET /orders-api/open',
      ),
      false,
    );
    testMatch.like(await production.inject({ method: 'GET', path: '/orders-api/open' }), {
      status: 500,
      body: { name: 'leyyo.core.InternalError' },
    });
    assert.ok(
      warned().some(
        (w) =>
          w.key === 'leyyo.server.route.unsecured' && w.params['route'] === 'GET /orders-api/open',
      ),
    );
    assert.equal(unsecured.loads, 1);
    config.$testReset();

    // A route of the record that a controller loaded at start serves already is never mounted.
    httpServer.$testReset();
    provider.$testClear('http-server');
    @Controller({ path: '/taken' })
    class TakenController {
      @Get('/:id')
      @Output('string')
      one(): string {
        return 'eager';
      }
    }
    const second = recordedController({ recorded: '/taken' });
    const shared = memoryServer([TakenController]);
    testMatch.like(warned().find((w) => w.key === 'leyyo.server.route.ambiguous')?.params, {
      routes: ['GET /orders-api/taken/:id', 'GET /orders-api/taken/:orderId'],
      closed: `${second.fqn.slice(second.fqn.lastIndexOf('.') + 1)}.one`,
    });
    testMatch.like(await shared.inject({ method: 'GET', path: '/orders-api/taken/9' }), {
      status: 200,
      body: 'eager',
    });
    assert.equal(second.loads, 0);

    // A lazy controller never serves a path under /leyyo/: its class is unknown at start.
    httpServer.$testReset();
    provider.$testClear('http-server');
    recordedController({ recorded: '/leyyo/orders' });
    assert.throws(
      () => {
        memoryServer([]);
      },
      testMatch.error({ code: 'leyyo.http.reserved-path' }),
    );
  });

  test('[server-t415] loadLazy loads every lazy controller once, shared with a first call; one that fails is logged and loads again on the next call', async () => {
    const lines = logger.$testCapture();
    // Nothing to load before any lazy controller is mounted.
    testMatch.same(await httpServer.loadLazy(), { loaded: [], failed: [] });
    const orders = recordedController();
    const failing = recordedController({ recorded: '/failing', failures: 1 });
    const memory = memoryServer([]);
    const [result, reply] = await Promise.all([
      httpServer.loadLazy(),
      memory.inject({ method: 'GET', path: '/orders-api/orders/7' }),
    ]);
    testMatch.same(result, { loaded: [orders.fqn], failed: [failing.fqn] });
    testMatch.like(reply, { status: 200, body: 'order 7' });
    // The call shared the load of loadLazy.
    assert.equal(orders.loads, 1);
    assert.ok(findByFqn(orders.fqn) !== undefined);
    const failed = lines.filter((l) => l.message === 'a lazy controller could not be loaded');
    testMatch.like(failed, [
      { error: { code: 'leyyo.http.lazy-load-failed' }, fields: { controller: failing.fqn } },
    ]);

    testMatch.same(await httpServer.loadLazy(), {
      loaded: [orders.fqn, failing.fqn],
      failed: [],
    });
    assert.equal(orders.loads, 1);
    assert.equal(failing.loads, 2);
    testMatch.like(await memory.inject({ method: 'GET', path: '/orders-api/failing/2' }), {
      status: 200,
      body: 'order 2',
    });
    assert.equal(failing.loads, 2);
  });

  test('[server-t418] a deprecated lazy controller sends its headers from the first call, which loads it; the method`s deprecation wins over the class`s', async () => {
    const controller = recordedController({ define: defineDeprecated });
    const memory = memoryServer([]);
    const one = await memory.inject({ method: 'GET', path: '/orders-api/orders/5' });
    testMatch.like(one, { status: 200, body: 'order 5' });
    assert.equal(controller.loads, 1);
    assert.equal(one.headers['Deprecation'], undefined);
    assert.equal(one.headers['Sunset'], 'Tue, 01 Jun 2027 00:00:00 GMT');
    assert.equal(one.headers['Link'], '</v2/orders>; rel="successor-version"');
    const invalid = await memory.inject({ method: 'GET', path: '/orders-api/orders/x' });
    assert.equal(invalid.status, 422);
    assert.equal(invalid.headers['Sunset'], 'Tue, 01 Jun 2027 00:00:00 GMT');
    const list = await memory.inject({ method: 'GET', path: '/orders-api/orders' });
    testMatch.like(list, { status: 200, body: 'orders' });
    assert.equal(list.headers['Deprecation'], '@1796083200');
    assert.equal(list.headers['Sunset'], undefined);
    assert.equal(list.headers['Link'], undefined);
    assert.equal(controller.loads, 1);
  });
});
