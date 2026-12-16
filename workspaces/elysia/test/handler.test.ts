// The handler of an Elysia application: used by an application of yours with its own hooks and
// routes, the start on the first call, and the peer from the server Elysia runs on.
import { afterAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { CALL_REQUEST, lifecycle, NoInput, Output, type HandlerContext } from '@leyyo/core';
import { Get } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { Elysia, ElysiaProvider } from '@leyyo/server-elysia';
import { defineEchoController } from '@leyyo/server/testing';

@Controller({ path: '/peers' })
export class PeerController {
  /** The peer of the call; `<none>` without one. */
  @Get()
  @NoInput()
  @Output('string')
  peer(_input: undefined, ctx?: HandlerContext): string {
    return ctx?.find(CALL_REQUEST)?.peer ?? '<none>';
  }
}

defineEchoController();
const leyyo = ElysiaProvider.create().http({ contextPath: 'fn' }).attach();

const app = new Elysia()
  .onAfterHandle(({ set }) => {
    set.headers['served-by'] = 'elysia';
  })
  .get('/health', () => 'ok')
  .use(leyyo.native);
const handler = ElysiaProvider.handler(app);

afterAll(async () => {
  await lifecycle.stop();
});

describe('the Elysia handler', () => {
  test('[server-t610] an application of yours uses it: its own routes answer, Leyyo answers its routes after the start on the first call', async () => {
    const echo = await handler(new Request('https://example.test/fn/echo?word=hi'));
    assert.equal(lifecycle.state, 'running');
    assert.equal(echo.status, 200);
    assert.deepEqual(await echo.json(), { word: 'hi' });
    const health = await handler(new Request('https://example.test/health'));
    assert.equal(await health.text(), 'ok');
    assert.equal(health.headers.get('served-by'), 'elysia');
    const missing = await handler(new Request('https://example.test/fn/nothing'));
    assert.equal(missing.status, 404);
  });

  test("[server-t611] the peer is the address the server Elysia runs on tells (Bun's requestIP)", async () => {
    // Elysia hands its handler the server it runs on; Bun's is given here as Bun.serve would.
    const server = { requestIP: () => ({ address: '10.0.0.9' }) };
    const response = await leyyo.fetch(new Request('https://example.test/fn/peers'), server);
    assert.equal(await response.json(), '10.0.0.9');
    const none = await leyyo.fetch(new Request('https://example.test/fn/peers'));
    assert.equal(await none.json(), '<none>');
  });
});
