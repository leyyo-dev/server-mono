import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import { provider } from '@leyyo/core';
import { httpServer, MemoryHttpProvider, type HttpRequest } from '@leyyo/server';

/** A server whose one route answers what it got: the parsed body and the raw bytes as text. */
function echo(): MemoryHttpProvider {
  const memory = MemoryHttpProvider.create().attach();
  httpServer.addRoute({
    method: 'POST',
    path: '/hooks',
    handle: (request: HttpRequest) =>
      Promise.resolve({
        status: 200,
        headers: {},
        body: {
          body: request.body,
          raw: request.rawBody === undefined ? null : new TextDecoder().decode(request.rawBody),
        },
      }),
  });
  return memory;
}

afterEach(() => {
  httpServer.$testReset();
  provider.$testClear('http-server');
});

describe('MemoryHttpProvider.inject and the raw body (common-1377)', () => {
  test('[server-t349] rawBody reaches the request as bytes; without body it is parsed by its content-type', async () => {
    const memory = echo();
    const json = await memory.inject({
      method: 'POST',
      path: '/hooks',
      headers: { 'Content-Type': 'application/json' },
      rawBody: '{"id":7}',
    });
    assert.deepEqual(json.body, { body: { id: 7 }, raw: '{"id":7}' });
    const text = await memory.inject({
      method: 'POST',
      path: '/hooks',
      headers: { 'content-type': 'text/plain' },
      rawBody: new TextEncoder().encode('a=b'),
    });
    assert.deepEqual(text.body, { body: 'a=b', raw: 'a=b' });
  });

  test('[server-t350] without rawBody the bytes are made from the body: a string as it is, other values as JSON', async () => {
    const memory = echo();
    const object = await memory.inject({ method: 'POST', path: '/hooks', body: { id: 7 } });
    assert.deepEqual(object.body, { body: { id: 7 }, raw: '{"id":7}' });
    const text = await memory.inject({ method: 'POST', path: '/hooks', body: 'plain' });
    assert.deepEqual(text.body, { body: 'plain', raw: 'plain' });
  });

  test('[server-t770] an object body goes out as application/json, text and a named type as they are', async () => {
    const memory = MemoryHttpProvider.create().attach();
    httpServer.addRoute({
      method: 'POST',
      path: '/type',
      handle: (request: HttpRequest) =>
        Promise.resolve({
          status: 200,
          headers: {},
          body: { type: request.headers['content-type'] ?? null },
        }),
    });
    const typeOf = async (parts: { body?: unknown; headers?: Record<string, string> }) =>
      (await memory.inject({ method: 'POST', path: '/type', ...parts })).body;
    assert.deepEqual(await typeOf({ body: { price: '100' } }), { type: 'application/json' });
    assert.deepEqual(await typeOf({ body: [1] }), { type: 'application/json' });
    assert.deepEqual(await typeOf({ body: 'plain' }), { type: null });
    assert.deepEqual(await typeOf({ body: new Uint8Array([1]) }), { type: null });
    assert.deepEqual(await typeOf({}), { type: null });
    assert.deepEqual(
      await typeOf({
        body: { a: '1' },
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      }),
      { type: 'application/x-www-form-urlencoded' },
    );
  });

  test('[server-t351] a given body wins over rawBody; no body and no rawBody gives no bytes', async () => {
    const memory = echo();
    const both = await memory.inject({
      method: 'POST',
      path: '/hooks',
      body: { id: 1 },
      rawBody: '{"id": 1}',
    });
    assert.deepEqual(both.body, { body: { id: 1 }, raw: '{"id": 1}' });
    const none = await memory.inject({ method: 'POST', path: '/hooks' });
    assert.deepEqual(none.body, { body: undefined, raw: null });
  });
});
