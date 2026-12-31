import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import { Field, Input, Output, provider, type HandlerContext } from '@leyyo/core';
import { Path, Post, Status } from '@leyyo/common-http';
import {
  Controller,
  HTTP_REQUEST,
  httpServer,
  MemoryHttpProvider,
  StreamBody,
  type HttpRequest,
} from '@leyyo/server';

class PartDto {
  @Path()
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Controller({ path: '/parts' })
class PartController {
  @Post('/:id')
  @StreamBody()
  @Input(PartDto)
  @Output('unknown')
  @Status(200)
  async take(input: PartDto, ctx?: HandlerContext): Promise<unknown> {
    const request = ctx?.find(HTTP_REQUEST);
    const pieces: number[] = [];
    for await (const piece of request?.bodyStream ?? []) pieces.push(...piece);
    return {
      id: input.id,
      pieces,
      isStream: request?.bodyStream !== undefined,
      hasBody: request?.body !== undefined,
      hasRaw: request?.rawBody !== undefined,
    };
  }
}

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

describe('MemoryHttpProvider.inject reads a body by its type, as a real server', () => {
  const OCTETS = { 'content-type': 'application/octet-stream' };

  test('[server-t787] a @StreamBody route gets bodyStream, with body and rawBody unset', async () => {
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [PartController] });
    const send = async (parts: object): Promise<unknown> => {
      const reply = await memory.inject({ method: 'POST', path: '/parts/p1', ...parts });
      assert.equal(reply.status, 200, JSON.stringify(reply.body));
      return reply.body;
    };
    const streamed = {
      id: 'p1',
      pieces: [1, 255],
      isStream: true,
      hasBody: false,
      hasRaw: false,
    };
    const bytes = new Uint8Array([1, 255]);
    assert.deepEqual(await send({ rawBody: bytes, headers: OCTETS }), streamed);
    assert.deepEqual(await send({ body: bytes, headers: OCTETS }), streamed);
    assert.deepEqual(await send({ body: {}, rawBody: bytes, headers: OCTETS }), streamed);
    // Without a byte there is no body, so no stream.
    assert.deepEqual(await send({ rawBody: new Uint8Array(), headers: OCTETS }), {
      ...streamed,
      pieces: [],
      isStream: false,
    });
    // JSON is read whole as on every route.
    assert.deepEqual(await send({ body: {} }), {
      ...streamed,
      pieces: [],
      isStream: false,
      hasBody: true,
      hasRaw: true,
    });
  });

  test('[server-t788] the stream of a @StreamBody route keeps the body limit', async () => {
    const memory = MemoryHttpProvider.create().http({ bodyLimitBytes: 1 }).attach();
    httpServer.mount({ controllers: [PartController] });
    const reply = await memory.inject({
      method: 'POST',
      path: '/parts/p1',
      rawBody: new Uint8Array([1, 2]),
      headers: OCTETS,
    });
    assert.equal(reply.status, 413);
  });

  test('[server-t789] without @StreamBody the bytes of a file stay bytes, and a form becomes its fields', async () => {
    const memory = MemoryHttpProvider.create().attach();
    let seen: unknown;
    httpServer.addRoute({
      method: 'POST',
      path: '/any',
      handle: (request: HttpRequest) => {
        seen = request.body;
        return Promise.resolve({ status: 200, headers: {}, body: undefined });
      },
    });
    const bytes = new Uint8Array([0, 255]);
    await memory.inject({ method: 'POST', path: '/any', rawBody: bytes, headers: OCTETS });
    assert.deepEqual(seen, bytes);
    await memory.inject({
      method: 'POST',
      path: '/any',
      rawBody: 'a=1&b=2&b=3',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    assert.deepEqual({ ...(seen as object) }, { a: '1', b: ['2', '3'] });
  });
});
