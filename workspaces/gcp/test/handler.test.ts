import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { lifecycle } from '@leyyo/core';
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
});
