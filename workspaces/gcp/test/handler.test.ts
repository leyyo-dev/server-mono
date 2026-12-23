import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { lifecycle, tracing, type CallTracer } from '@leyyo/core';
import { GoogleFunctionsProvider } from '@leyyo/server-gcp';
import { defineEchoController } from '@leyyo/server/testing';
import { getTestServer } from '@google-cloud/functions-framework/testing';

// The fixture registers GET /echo?word=... when it is defined.
const EchoController = defineEchoController();

// The entry module of a function: attach, then register under the deployment's target.
GoogleFunctionsProvider.create().http({ contextPath: 'fn' }).attach();
GoogleFunctionsProvider.register();

const server = getTestServer('leyyo-http');
let origin = '';

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve();
    });
  });
  origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterAll(async () => {
  server.close();
  await lifecycle.stop();
});

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

describe('the Cloud Run function', () => {
  test('[server-t271] starts the application on the first call only, then answers through the framework', async () => {
    const start = vi.spyOn(lifecycle, 'start');
    const [first, second] = await Promise.all([
      fetch(`${origin}/fn/echo?word=a`),
      fetch(`${origin}/fn/echo?word=b`),
    ]);
    assert.equal(lifecycle.state, 'running');
    assert.equal(start.mock.calls.length, 1);
    testMatch.same(await first.json(), { word: 'a' });
    testMatch.same(await second.json(), { word: 'b' });
    assert.equal(EchoController.name, 'EchoController');
  });

  test('[server-t272] the trace id correlates a request without a correlation id', async () => {
    const w3c = await fetch(`${origin}/fn/echo?word=a`, {
      headers: { traceparent: `00-${TRACE}-00f067aa0ba902b7-01` },
    });
    assert.equal(w3c.headers.get('correlation-id'), TRACE);
    const google = await fetch(`${origin}/fn/echo?word=a`, {
      headers: { 'x-cloud-trace-context': `${TRACE}/1;o=1` },
    });
    assert.equal(google.headers.get('correlation-id'), TRACE);
    const given = await fetch(`${origin}/fn/echo?word=a`, {
      headers: { 'correlation-id': 'given-1', traceparent: `00-${TRACE}-00f067aa0ba902b7-01` },
    });
    assert.equal(given.headers.get('correlation-id'), 'given-1');
  });

  test('[server-t653] the tracer of the application names the trace id first, the headers are the fallback', async () => {
    const own = 'a'.repeat(32);
    // A tracer whose propagator reads a format of its own (B3), not `traceparent`.
    const tracer: CallTracer = {
      start: () => ({ within: (fn) => fn(), end: () => undefined }),
      inject: () => undefined,
      extract: () => undefined,
      activeIds: () => undefined,
      idsOf: (headers) => {
        const b3 = headers['b3'];
        return typeof b3 === 'string'
          ? { traceId: b3.slice(0, 32), spanId: b3.slice(33) }
          : undefined;
      },
    };
    tracing.use(tracer);
    try {
      const b3 = await fetch(`${origin}/fn/echo?word=a`, {
        headers: { b3: `${own}-00f067aa0ba902b7`, traceparent: `00-${TRACE}-00f067aa0ba902b7-01` },
      });
      assert.equal(b3.headers.get('correlation-id'), own);
      // The tracer names none: the headers read here still correlate the call.
      const google = await fetch(`${origin}/fn/echo?word=a`, {
        headers: { 'x-cloud-trace-context': `${TRACE}/1;o=1` },
      });
      assert.equal(google.headers.get('correlation-id'), TRACE);
      const given = await fetch(`${origin}/fn/echo?word=a`, {
        headers: { 'correlation-id': 'given-2', b3: `${own}-00f067aa0ba902b7` },
      });
      assert.equal(given.headers.get('correlation-id'), 'given-2');
    } finally {
      tracing.$testReset();
    }
  });

  test('[server-t661] a tracer that fails on the headers leaves the trace id to the headers read here', async () => {
    const tracer: CallTracer = {
      start: () => ({ within: (fn) => fn(), end: () => undefined }),
      inject: () => undefined,
      extract: () => undefined,
      activeIds: () => undefined,
      idsOf: () => {
        throw new TypeError('a broken propagator');
      },
    };
    tracing.use(tracer);
    try {
      const w3c = await fetch(`${origin}/fn/echo?word=a`, {
        headers: { traceparent: `00-${TRACE}-00f067aa0ba902b7-01` },
      });
      assert.equal(w3c.status, 200);
      assert.equal(w3c.headers.get('correlation-id'), TRACE);
    } finally {
      tracing.$testReset();
    }
  });

  test('[server-t662] a traceparent that is not one is passed over: the Google header, then the execution id', async () => {
    const other = 'b'.repeat(32);
    const google = await fetch(`${origin}/fn/echo?word=a`, {
      headers: { traceparent: `00-${TRACE}-short-01`, 'x-cloud-trace-context': `${other}/1;o=1` },
    });
    assert.equal(google.headers.get('correlation-id'), other);
    const execution = await fetch(`${origin}/fn/echo?word=a`, {
      headers: { traceparent: 'not-a-trace', 'function-execution-id': 'exec-1' },
    });
    assert.equal(execution.headers.get('correlation-id'), 'exec-1');
  });
});
