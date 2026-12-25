// Elysia's hooks and routes before Leyyo's route on Node.js: the headers they set go with Leyyo's
// answer, its own routes answer, and an error they throw gets Leyyo's error answer.
import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { provider } from '@leyyo/core';
import { httpServer } from '@leyyo/server';
import { ElysiaNodeProvider } from '@leyyo/server-elysia/node';
import { defineEchoController } from '@leyyo/server/testing';

let origin = '';

/** A body that fails after its first chunk, as a proxied upstream lost half way. */
const brokenBody = (): ReadableStream<Uint8Array> => {
  let isStarted = false;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (isStarted) {
        controller.error(new TypeError('the upstream went away'));
        return;
      }
      isStarted = true;
      controller.enqueue(new TextEncoder().encode('first'));
    },
  });
};

beforeAll(async () => {
  const elysia = ElysiaNodeProvider.create()
    .http({ port: 0, host: '127.0.0.1', contextPath: 'app' })
    .attach();
  elysia.native
    .onRequest(({ request, set }) => {
      set.headers['served-by'] = 'elysia';
      if (new URL(request.url).pathname === '/app/broken') {
        throw new TypeError('broken hook');
      }
    })
    .get('/app/health', () => 'ok');
  elysia.native.get('/app/proxy', () => new Response(brokenBody()));
  httpServer.mount({ controllers: [defineEchoController()] });
  const address = await elysia.listen();
  origin = `http://127.0.0.1:${String(address.port)}`;
});

afterAll(async () => {
  await httpServer.close();
  httpServer.$testReset();
  provider.$testClear('http-server');
});

describe("Elysia's hooks on Node.js", () => {
  test("[server-t615] run before Leyyo's route: their headers go with Leyyo's answer, its routes answer, and their error gets Leyyo's error answer", async () => {
    const echo = await fetch(`${origin}/app/echo?word=hi`);
    assert.equal(echo.status, 200);
    assert.deepEqual(await echo.json(), { word: 'hi' });
    assert.equal(echo.headers.get('served-by'), 'elysia');

    const health = await fetch(`${origin}/app/health`);
    assert.equal(health.status, 200);
    assert.equal(await health.text(), 'ok');
    assert.equal(health.headers.get('served-by'), 'elysia');

    const broken = await fetch(`${origin}/app/broken`);
    assert.equal(broken.status, 500);
    assert.match(broken.headers.get('content-type') ?? '', /json/);
    assert.equal(typeof ((await broken.json()) as Record<string, unknown>)['name'], 'string');

    const missing = await fetch(`${origin}/app/nothing`);
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get('served-by'), 'elysia');
  });

  test("[server-t743] a body of the framework's own route that breaks half way fails its request only, never the process", async () => {
    const failures: unknown[] = [];
    const note = (e: unknown): void => {
      failures.push(e);
    };
    process.on('uncaughtException', note);
    process.on('unhandledRejection', note);
    try {
      await assert.rejects(async () => {
        const answer = await fetch(`${origin}/app/proxy`);
        await answer.text();
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.deepEqual(failures, []);
      const after = await fetch(`${origin}/app/echo?word=hi`);
      assert.equal(after.status, 200);
    } finally {
      process.off('uncaughtException', note);
      process.off('unhandledRejection', note);
    }
  });
});
