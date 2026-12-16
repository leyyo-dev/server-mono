// The handler of a Hono application: mounted into an application of yours with its own middleware
// and routes, the start on the first call, the platform's bindings and waitUntil.
import { afterAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { backgroundWork, lifecycle } from '@leyyo/core';
import { Hono, HonoProvider } from '@leyyo/server-hono';
import { defineEchoController } from '@leyyo/server/testing';

/** The bindings each call's `peerOf` was given. */
const seen: unknown[] = [];

// The fixture's word `defer-<ms>` leaves work of that many milliseconds after the answer.
defineEchoController();
const leyyo = HonoProvider.create()
  .hono({
    peerOf: (_request, env) => {
      seen.push(env);
      return (env as { ip?: string } | undefined)?.ip;
    },
  })
  .http({ contextPath: 'fn' })
  .attach();

const app = new Hono();
app.use(async (c, next) => {
  await next();
  c.header('Served-By', 'hono');
});
app.get('/health', (c) => c.text('ok'));
app.route('/', leyyo.native);
const handler = HonoProvider.handler(app);

afterAll(async () => {
  await backgroundWork.settle();
  await lifecycle.stop();
});

describe('the Hono handler', () => {
  test('[server-t606] an application of yours mounts it: its middleware runs first, its own routes answer, Leyyo answers its routes after the start on the first call', async () => {
    const echo = await handler(new Request('https://example.test/fn/echo?word=hi'));
    assert.equal(lifecycle.state, 'running');
    assert.equal(echo.status, 200);
    assert.deepEqual(await echo.json(), { word: 'hi' });
    assert.equal(echo.headers.get('served-by'), 'hono');
    const health = await handler(new Request('https://example.test/health'));
    assert.equal(await health.text(), 'ok');
    assert.equal(health.headers.get('served-by'), 'hono');
    const missing = await handler(new Request('https://example.test/fn/nothing'));
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get('served-by'), 'hono');
  });

  test("[server-t607] the platform's bindings reach peerOf, and deferred work goes to the waitUntil of its execution context", async () => {
    const kept: Promise<unknown>[] = [];
    const env = { ip: '10.0.0.7' };
    const context = {
      waitUntil: (w: Promise<unknown>) => kept.push(w),
      passThroughOnException: () => undefined,
      props: {},
    };
    const response = await handler(
      new Request('https://example.test/fn/echo?word=defer-50'),
      env,
      context,
    );
    assert.equal(response.status, 200);
    assert.equal(seen.at(-1), env);
    // The answer did not wait for the work: the platform keeps it.
    assert.equal(kept.length, 1);
    await Promise.all(kept);
  });

  test('[server-t608] without an execution context the answer goes out at once, the work left to a server that keeps running', async () => {
    const response = await handler(new Request('https://example.test/fn/echo?word=defer-50'));
    assert.equal(response.status, 200);
    assert.equal(backgroundWork.pending, 1);
    await backgroundWork.settle();
  });
});
