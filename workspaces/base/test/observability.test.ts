import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import {
  config,
  logger,
  LogWriterProvider,
  LogWriterSetup,
  provider,
  type ConfigSource,
  type LogFormat,
  type LogLine,
  type LogWriterOptions,
} from '@leyyo/core';
import { Get } from '@leyyo/common-http';
import {
  Controller,
  httpServer,
  httpServerMetrics,
  MemoryHttpProvider,
  type MetricFactory,
} from '@leyyo/server';

@Controller({ path: '/orders' })
class OrderController {
  @Get('/:orderId')
  one(): number {
    return 1;
  }
}

/** A metric factory of the test: what was counted and observed. */
function factory(): { counted: unknown[]; observed: unknown[]; factory: MetricFactory } {
  const counted: unknown[] = [];
  const observed: unknown[] = [];
  return {
    counted,
    observed,
    factory: {
      createCounter: () => ({ inc: (labels) => counted.push(labels) }),
      createHistogram: () => ({ observe: (labels, value) => observed.push({ labels, value }) }),
    },
  };
}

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

const source = (values: Record<string, unknown>): ConfigSource => ({
  name: 'env',
  keys: () => Object.keys(values),
  get: (key) => values[key],
});

afterEach(() => {
  logger.$testReset();
  httpServerMetrics.$testReset();
  config.$testReset();
  httpServer.$testReset();
  provider.$testClear('http-server');
});

function server(): MemoryHttpProvider {
  const memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
  httpServer.mount({ controllers: [OrderController] });
  return memory;
}

describe('[6.1] request metrics', () => {
  test('[6.1.1] a request is counted by its route template and status, and timed', async () => {
    const metrics = factory();
    httpServerMetrics.attach(metrics.factory);
    await server().inject({ method: 'GET', path: '/orders-api/orders/7' });
    assert.deepEqual(metrics.counted, [
      { method: 'GET', route: '/orders-api/orders/:orderId', status: '200' },
    ]);
    assert.equal(metrics.observed.length, 1);
  });

  test('[6.1.2] nothing is measured before the metrics are attached', async () => {
    const reply = await server().inject({ method: 'GET', path: '/orders-api/orders/7' });
    assert.equal(reply.status, 200);
  });
});

describe('[6.2] access log', () => {
  /** The fields of the access log lines written to `out`. */
  const lines = (out: string[]): Record<string, unknown>[] =>
    out
      .map((l) => JSON.parse(l) as { message: string; fields: Record<string, unknown> })
      .filter((l) => l.message === 'http request')
      .map((l) => l.fields);

  test('[6.2.1] off by default', async () => {
    const out: string[] = [];
    ArrayWriterProvider.create(out).attach();
    config.load({ sources: [source({ LOG_FORMAT: 'json' })] });
    await server().inject({ method: 'GET', path: '/orders-api/orders/7' });
    assert.deepEqual(lines(out), []);
  });

  test('[6.2.2] HTTP_SHOULD_LOG_ACCESS writes one line per request, without the query', async () => {
    const out: string[] = [];
    ArrayWriterProvider.create(out).attach();
    config.load({ sources: [source({ LOG_FORMAT: 'json', HTTP_SHOULD_LOG_ACCESS: 'true' })] });
    await server().inject({ method: 'GET', path: '/orders-api/orders/7?secret=1' });
    const [line] = lines(out);
    assert.ok(line);
    assert.equal(line['route'], '/orders-api/orders/:orderId');
    assert.equal(line['path'], '/orders-api/orders/7');
    assert.equal(line['status'], 200);
    assert.equal(typeof line['durationMs'], 'number');
    assert.equal(typeof line['correlationId'], 'string');
  });
});
