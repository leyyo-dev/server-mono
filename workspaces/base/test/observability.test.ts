import { strict as assert } from 'node:assert';
import { afterEach, beforeAll, describe, test, vi } from 'vitest';
import {
  asl,
  config,
  logger,
  LogWriterProvider,
  LogWriterSetup,
  provider,
  testResets,
  type LogFormat,
  type LogLine,
  type LogWriterOptions,
  Output,
  ConflictError,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { Get } from '@leyyo/common-http';
import {
  Controller,
  httpErrorFilters,
  httpServer,
  httpServerMetrics,
  type MemoryHttpProvider,
  readBody,
  UnexpectedUploadError,
} from '@leyyo/server';
import { memoryServer } from './fixtures.ts';
import type { LoopWatch } from '../src/server/loop-watch.ts';

/** Under `dist` the package is the built copy, and a source module beside it is another one. */
const IS_DIST = process.env['LEYYO_TEST_MODE'] === 'dist';
/** The loop watch of the server under test: an internal module, read from the source only. */
let loopWatch: LoopWatch;
beforeAll(async () => {
  if (!IS_DIST) {
    ({ loopWatch } = await import('../src/server/loop-watch.ts'));
  }
});

@Controller({ path: '/orders' })
class OrderController {
  @Get('/:orderId')
  @Output('number')
  one(): number {
    return 1;
  }

  /** Holds the event loop for 300 ms, as a large synchronous copy would. */
  @Get('/held/now')
  @Output('number')
  held(): number {
    const until = performance.now() + 300;
    while (performance.now() < until) {
      // Busy: nothing else runs.
    }
    return 2;
  }

  /** Notes the running routes of the watch, then answers. */
  @Get('/watched/ok')
  @Output('number')
  async watchedOk(): Promise<number> {
    seenRunning.push(new Map(loopWatch.running));
    await Promise.resolve();
    return 3;
  }

  /** Notes the running routes of the watch, then fails. */
  @Get('/watched/fail')
  @Output('number')
  async watchedFail(): Promise<number> {
    seenRunning.push(new Map(loopWatch.running));
    await Promise.resolve();
    throw new ConflictError('watched');
  }
}

/** The running routes of the loop watch, as the handlers saw them. */
const seenRunning: ReadonlyMap<string, number>[] = [];

/** A log writer of the test: keeps every line as JSON. */
class ArrayWriterProvider extends LogWriterProvider<string[]> {
  readonly formats: readonly LogFormat[] = ['json'];
  readonly native: string[];

  static create(out: string[]): LogWriterSetup<ArrayWriterProvider> {
    return new LogWriterSetup(undefined, (o, n) => new ArrayWriterProvider(n, out, o.writer));
  }

  protected constructor(name: string | undefined, out: string[], options?: LogWriterOptions) {
    super('array', name, options);
    this.native = out;
  }

  protected write(line: LogLine): void {
    this.native.push(this.json(line));
  }
}

afterEach(async () => {
  logger.$testReset();
  httpServerMetrics.$testReset();
  httpErrorFilters.$testReset();
  config.$testReset();
  httpServer.$testReset();
  provider.$testClear('http-server');
  // Unplugs the recorder of the core contracts (healthChecks, metricFactory, drainNeeds).
  await testResets.$testRun();
});

const server = (): MemoryHttpProvider => memoryServer([OrderController]);

describe('request metrics', () => {
  test('[server-t250] a request is counted by its route template and status, and timed', async () => {
    const infra = testTool.infra();
    await server().inject({ method: 'GET', path: '/orders-api/orders/7' });
    assert.deepEqual(
      infra.metrics.get('http_server_requests_total')?.calls.map((c) => c.labels),
      [{ method: 'GET', route: '/orders-api/orders/:orderId', status: '200' }],
    );
    assert.equal(infra.metrics.get('http_server_request_duration_seconds')?.calls.length, 1);
  });

  test('[server-t251] nothing is measured before a metrics package is plugged in', async () => {
    const reply = await server().inject({ method: 'GET', path: '/orders-api/orders/7' });
    assert.equal(reply.status, 200);
    const infra = testTool.infra();
    assert.deepEqual(infra.metrics.get('http_server_requests_total')?.calls, []);
  });
});

describe('access log', () => {
  /** The fields of the access log lines written to `out`. */
  const lines = (out: string[]): Record<string, unknown>[] =>
    out
      .map((l) => JSON.parse(l) as { message: string; fields: Record<string, unknown> })
      .filter((l) => l.message === 'http request')
      .map((l) => l.fields);

  test('[server-t252] off by default', async () => {
    const out: string[] = [];
    ArrayWriterProvider.create(out).attach();
    config.load({ sources: [testTool.source({ LOG_FORMAT: 'json' }, 'env')] });
    await server().inject({ method: 'GET', path: '/orders-api/orders/7' });
    assert.deepEqual(lines(out), []);
  });

  test('[server-t488] a malformed correlation id is replaced and logged at debug once, cut, with the new id', async () => {
    const out: string[] = [];
    ArrayWriterProvider.create(out).attach();
    config.load({
      sources: [testTool.source({ LOG_FORMAT: 'json', LOG_LEVEL: 'debug' }, 'env')],
    });
    const sent = 'x'.repeat(2000);
    const reply = await server().inject({
      method: 'GET',
      path: '/orders-api/orders/7',
      headers: { 'correlation-id': sent },
    });
    const given = reply.headers['Correlation-Id'];
    assert.notEqual(given, sent);
    const replaced = (): { message: string; fields: Record<string, unknown> }[] =>
      out
        .map((l) => JSON.parse(l) as { message: string; fields: Record<string, unknown> })
        .filter((l) => l.message === 'a malformed correlation id was replaced');
    // Said by `correlation` of @leyyo/core, once: the server writes no line of its own.
    await testTool.until(() => replaced().length > 0);
    assert.equal(replaced().length, 1);
    testMatch.like(replaced()[0]?.fields, {
      length: 2000,
      start: `${'x'.repeat(64)}…`,
      correlationId: given,
    });
  });

  test('[server-t253] HTTP_SHOULD_LOG_ACCESS writes one line per request, without the query', async () => {
    const out: string[] = [];
    ArrayWriterProvider.create(out).attach();
    config.load({
      sources: [testTool.source({ LOG_FORMAT: 'json', HTTP_SHOULD_LOG_ACCESS: 'true' }, 'env')],
    });
    await server().inject({ method: 'GET', path: '/orders-api/orders/7?secret=1' });
    const [line] = lines(out);
    assert.ok(line);
    assert.equal(line['route'], '/orders-api/orders/:orderId');
    assert.equal(line['path'], '/orders-api/orders/7');
    assert.equal(line['status'], 200);
    assert.equal(typeof line['durationMs'], 'number');
    assert.equal(typeof line['correlationId'], 'string');
  });

  test('[server-t254] SERVER_SHOULD_LOG_ACCESS turns it on; HTTP_SHOULD_LOG_ACCESS is its older alias', async () => {
    const out: string[] = [];
    ArrayWriterProvider.create(out).attach();
    config.load({
      sources: [testTool.source({ LOG_FORMAT: 'json', SERVER_SHOULD_LOG_ACCESS: 'true' }, 'env')],
    });
    await server().inject({ method: 'GET', path: '/orders-api/orders/7' });
    assert.equal(lines(out).length, 1);
  });

  test('[server-t725] without SERVER_SHOULD_LOG_ACCESS the line is written in development only; false turns it off there', async () => {
    const counts: Record<string, number> = {};
    for (const [name, values] of [
      ['development', { DEPLOY_ENV: 'development' }],
      ['test', { DEPLOY_ENV: 'test' }],
      ['production', { DEPLOY_ENV: 'production' }],
      ['off', { DEPLOY_ENV: 'development', SERVER_SHOULD_LOG_ACCESS: 'false' }],
    ] as const) {
      const out: string[] = [];
      ArrayWriterProvider.create(out).attach();
      config.load({ sources: [testTool.source({ LOG_FORMAT: 'json', ...values }, 'env')] });
      await server().inject({ method: 'GET', path: '/orders-api/orders/7' });
      counts[name] = lines(out).length;
      config.$testReset();
      httpServer.$testReset();
      provider.$testClear('http-server');
      provider.$testClear('log-writer');
    }
    testMatch.same(counts, { development: 1, test: 0, production: 0, off: 0 });
  });
});

describe('a request no route takes', () => {
  test('[server-t487] a method outside HTTP and PATCH is measured as _OTHER, whatever node:http knows', async () => {
    const infra = testTool.infra();
    const memory = server();
    for (const method of ['PURGE', 'PROPFIND', 'REPORT', 'DELETE']) {
      // A method no route type names reaches the server as the client sent it.
      await memory.inject({ method: method as 'GET', path: '/orders-api/nothing' });
    }
    assert.deepEqual(
      infra.metrics.get('http_server_requests_total')?.calls.map((c) => c.labels['method']),
      ['_OTHER', '_OTHER', '_OTHER', 'DELETE'],
    );
  });

  test('[server-t408] a 404 is measured without a route, logged with its correlation id and filtered in its call', async () => {
    const infra = testTool.infra();
    const out: string[] = [];
    ArrayWriterProvider.create(out).attach();
    config.load({
      sources: [testTool.source({ LOG_FORMAT: 'json', SERVER_SHOULD_LOG_ACCESS: 'true' }, 'env')],
    });
    const seen: (string | undefined)[] = [];
    httpErrorFilters.add(() => {
      seen.push(asl.correlationId);
      return undefined;
    });
    const reply = await server().inject({
      method: 'GET',
      path: '/orders-api/nothing',
      headers: { 'correlation-id': 'obs-404' },
    });
    assert.equal(reply.status, 404);
    assert.equal(reply.headers['Correlation-Id'], 'obs-404');
    assert.deepEqual(seen, ['obs-404']);
    assert.deepEqual(
      infra.metrics.get('http_server_requests_total')?.calls.map((c) => c.labels),
      [{ method: 'GET', route: '', status: '404' }],
    );
    const line = out
      .map(
        (l) =>
          JSON.parse(l) as {
            message: string;
            fields: Record<string, unknown>;
            context?: Record<string, unknown>;
          },
      )
      .find((l) => l.message === 'http request');
    assert.ok(line);
    // The line is written in the call's context, as a route's line is.
    assert.equal(line.context?.['correlationId'], 'obs-404');
    assert.equal(line.fields['correlationId'], 'obs-404');
    assert.equal(line.fields['status'], 404);
    assert.equal(line.fields['path'], '/orders-api/nothing');
    assert.equal('route' in line.fields, false);
  });
});

describe('a refused upload', () => {
  test('[server-t495] a file of a field the route does not declare is logged at debug with its field', async () => {
    const out: string[] = [];
    ArrayWriterProvider.create(out).attach();
    config.load({
      sources: [testTool.source({ LOG_FORMAT: 'json', LOG_LEVEL: 'debug' }, 'env')],
    });
    const text =
      '--b\r\nContent-Disposition: form-data; name="other"; filename="b.bin"\r\n' +
      'Content-Type: application/octet-stream\r\n\r\nxyz\r\n--b--\r\n';
    await assert.rejects(
      readBody(
        new TextEncoder().encode(text),
        { 'content-type': 'multipart/form-data; boundary=b' },
        {
          bodyLimitBytes: 200,
          uploadLimitBytes: 1000,
          uploadFields: new Map([['photo', { field: 'photo' }]]),
        },
      ),
      UnexpectedUploadError,
    );
    const line = out
      .map((l) => JSON.parse(l) as { message: string; fields: Record<string, unknown> })
      .find((l) => l.message === 'a file in a field the route does not declare is refused');
    testMatch.like(line?.fields, { field: 'other', declared: ['photo'] });
  });
});

describe('the watch of the event loop', () => {
  test('[server-t529] a call that holds the event loop past SERVER_LOOP_HOLD_WARN_MS is logged with its route', async () => {
    const out: string[] = [];
    ArrayWriterProvider.create(out).attach();
    config.load({
      sources: [testTool.source({ LOG_FORMAT: 'json', SERVER_LOOP_HOLD_WARN_MS: '200' }, 'env')],
    });
    const memory = server();
    await httpServer.listen();
    const held = (): { fields: Record<string, unknown> } | undefined =>
      out
        .map((l) => JSON.parse(l) as { message: string; fields: Record<string, unknown> })
        .find((l) => l.message === 'the event loop was held');
    // A tick of the watch first, so the hold is measured from a running watch.
    await new Promise((resolve) => setTimeout(resolve, 120));
    const reply = await memory.inject({ method: 'GET', path: '/orders-api/orders/held/now' });
    assert.equal(reply.status, 200);
    await vi.waitFor(() => {
      assert.notEqual(held(), undefined);
    });
    testMatch.like(held()?.fields, {
      thresholdMs: 200,
      routes: ['GET /orders-api/orders/held/now'],
    });
    assert.ok((held()?.fields['heldMs'] as number) >= 200);
  });

  // The watch is not part of the package's API, so the built package is not asked for it.
  test.skipIf(IS_DIST)(
    '[server-t641] a route is running in the watch while its call runs and leaves it after an answer or an error (server-532)',
    async () => {
      seenRunning.length = 0;
      const memory = server();
      await httpServer.listen();
      const ok = memory.inject({ method: 'GET', path: '/orders-api/orders/watched/ok' });
      const failed = memory.inject({ method: 'GET', path: '/orders-api/orders/watched/fail' });
      testMatch.like(await ok, { status: 200, body: 3 });
      testMatch.like(await failed, { status: 409 });
      // Each handler saw its own route running; the order of the two calls is not fixed.
      assert.equal(seenRunning.length, 2);
      assert.ok(seenRunning.some((r) => r.get('GET /orders-api/orders/watched/ok') === 1));
      assert.ok(seenRunning.some((r) => r.get('GET /orders-api/orders/watched/fail') === 1));
      assert.equal(loopWatch.running.size, 0);
      testMatch.like(await memory.inject({ method: 'GET', path: '/orders-api/nothing' }), {
        status: 404,
      });
      assert.equal(loopWatch.running.size, 0);
    },
  );
});
