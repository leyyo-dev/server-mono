// Koa's middleware before Leyyo's routes: it adds headers, answers a request itself, and an error it
// throws gets Leyyo's error answer.
import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { provider } from '@leyyo/core';
import { httpServer } from '@leyyo/server';
import { KoaProvider } from '@leyyo/server-koa';
import { defineEchoController } from '@leyyo/server/testing';

let origin = '';

beforeAll(async () => {
  const koa = KoaProvider.create()
    .http({ port: 0, host: '127.0.0.1', contextPath: 'app' })
    .attach();
  koa.native.use(async (ctx, next) => {
    ctx.set('Served-By', 'koa');
    if (ctx.path === '/app/health') {
      ctx.body = 'ok';
      return;
    }
    if (ctx.path === '/app/broken') {
      throw new TypeError('broken middleware');
    }
    await next();
  });
  httpServer.mount({ controllers: [defineEchoController()] });
  const address = await koa.listen();
  origin = `http://127.0.0.1:${String(address.port)}`;
});

afterAll(async () => {
  await httpServer.close();
  httpServer.$testReset();
  provider.$testClear('http-server');
});

describe("Koa's middleware", () => {
  test("[server-t609] runs before Leyyo's routes: it sets headers, answers a request itself, and its error gets Leyyo's error answer", async () => {
    const echo = await fetch(`${origin}/app/echo?word=hi`);
    assert.equal(echo.status, 200);
    assert.deepEqual(await echo.json(), { word: 'hi' });
    assert.equal(echo.headers.get('served-by'), 'koa');

    const health = await fetch(`${origin}/app/health`);
    assert.equal(health.status, 200);
    assert.equal(await health.text(), 'ok');

    const broken = await fetch(`${origin}/app/broken`);
    assert.equal(broken.status, 500);
    assert.match(broken.headers.get('content-type') ?? '', /json/);
    const body = (await broken.json()) as Record<string, unknown>;
    assert.equal(typeof body['name'], 'string');

    const missing = await fetch(`${origin}/app/nothing`);
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get('served-by'), 'koa');
  });
});
