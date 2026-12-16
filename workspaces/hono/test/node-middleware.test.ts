// Hono's middleware and routes before Leyyo's route on Node.js: its headers go with Leyyo's
// answer, its own routes answer, and an error it throws gets Leyyo's error answer.
import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { provider } from '@leyyo/core';
import { httpServer } from '@leyyo/server';
import { HonoNodeProvider } from '@leyyo/server-hono/node';
import { defineEchoController } from '@leyyo/server/testing';

let origin = '';

beforeAll(async () => {
  const hono = HonoNodeProvider.create()
    .http({ port: 0, host: '127.0.0.1', contextPath: 'app' })
    .attach();
  hono.native.use(async (c, next) => {
    c.header('Served-By', 'hono');
    if (c.req.path === '/app/broken') {
      throw new TypeError('broken middleware');
    }
    await next();
  });
  hono.native.get('/app/health', (c) => c.text('ok'));
  httpServer.mount({ controllers: [defineEchoController()] });
  const address = await hono.listen();
  origin = `http://127.0.0.1:${String(address.port)}`;
});

afterAll(async () => {
  await httpServer.close();
  httpServer.$testReset();
  provider.$testClear('http-server');
});

describe("Hono's middleware on Node.js", () => {
  test("[server-t614] runs before Leyyo's route: its headers go with Leyyo's answer, its routes answer, and its error gets Leyyo's error answer", async () => {
    const echo = await fetch(`${origin}/app/echo?word=hi`);
    assert.equal(echo.status, 200);
    assert.deepEqual(await echo.json(), { word: 'hi' });
    assert.equal(echo.headers.get('served-by'), 'hono');

    const health = await fetch(`${origin}/app/health`);
    assert.equal(health.status, 200);
    assert.equal(await health.text(), 'ok');
    assert.equal(health.headers.get('served-by'), 'hono');

    const broken = await fetch(`${origin}/app/broken`);
    assert.equal(broken.status, 500);
    assert.match(broken.headers.get('content-type') ?? '', /json/);
    assert.equal(typeof ((await broken.json()) as Record<string, unknown>)['name'], 'string');

    const missing = await fetch(`${origin}/app/nothing`);
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get('served-by'), 'hono');
  });
});
