import { gzipSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Fqn, Input, Output, provider, type HandlerContext } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { Post } from '@leyyo/common-http';
import { Controller, HTTP_REQUEST, httpServer, type HttpServerProvider } from '@leyyo/server';
import { GoogleFunctionsProvider } from '@leyyo/server-gcp';
import { send } from './send.ts';

/** The body a handler got: its kind and its value. */
@Controller({ path: '/body' })
@Fqn('test.gcp.BodyController')
class BodyController {
  @Post('/echo')
  @Input('unknown')
  @Output('unknown')
  echo(_input: unknown, ctx: HandlerContext): unknown {
    const body = ctx.find(HTTP_REQUEST)?.body;
    if (body instanceof Uint8Array) {
      return { kind: 'bytes', text: Buffer.from(body).toString() };
    }
    return { kind: typeof body, value: body };
  }
}

let server: HttpServerProvider;

beforeAll(async () => {
  server = GoogleFunctionsProvider.create().http({ contextPath: 'gcp-body' }).attach();
  httpServer.mount({ controllers: [BodyController] });
  await server.listen();
});

afterAll(async () => {
  await httpServer.close();
  httpServer.$testReset();
  provider.$testClear('http-server');
});

/** A POST through the Functions Framework, with its status and text. */
async function post(
  body: string | Uint8Array,
  headers: Record<string, string>,
): Promise<{ status: number; type: string; text: string }> {
  const res = await send(
    server,
    new Request('http://function.test/gcp-body/body/echo', { method: 'POST', headers, body }),
  );
  return {
    status: res.status,
    type: res.headers.get('content-type') ?? '',
    text: await res.text(),
  };
}

/** A Leyyo error answer: JSON with the error's name, never the framework's page or a path. */
function assertLeyyoError(answer: { status: number; type: string; text: string }, name: string) {
  assert.equal(answer.status, 400, answer.text);
  assert.ok(answer.type.startsWith('application/json'), answer.type);
  assert.ok(!answer.text.includes('<html') && !answer.text.includes('node_modules'), answer.text);
  testMatch.like(JSON.parse(answer.text), { name });
}

describe('the bodies the Functions Framework refuses', () => {
  test('[server-t335] broken JSON and a top-level value reach Leyyo, never the framework page', async () => {
    const json = { 'content-type': 'application/json' };
    assertLeyyoError(await post('{"a":', json), 'leyyo.http.InvalidBodyError');
    assertLeyyoError(await post('nope', json), 'leyyo.http.InvalidBodyError');
    const value = await post('42', json);
    assert.equal(value.status, 201, value.text);
    testMatch.same(JSON.parse(value.text), { kind: 'number', value: 42 });
  });

  test('[server-t336] a body the framework does not read is read by Leyyo from the stream', async () => {
    const charset = await post('{"a":1}', { 'content-type': 'application/json; charset=utf-99' });
    assert.equal(charset.status, 201, charset.text);
    testMatch.same(JSON.parse(charset.text), { kind: 'object', value: { a: 1 } });
    const text = await post('hello', { 'content-type': 'text/plain; charset=nope' });
    assert.equal(text.status, 201, text.text);
    testMatch.same(JSON.parse(text.text), { kind: 'string', value: 'hello' });
    const encoded = await post('{"a":2}', {
      'content-type': 'application/json',
      'content-encoding': 'nope',
    });
    assert.equal(encoded.status, 201, encoded.text);
    testMatch.same(JSON.parse(encoded.text), { kind: 'object', value: { a: 2 } });
  });

  test('[server-t337] a body the framework read and lost is 400; the parsers stay as they were', async () => {
    const broken = gzipSync('{"a":1}').subarray(0, 8);
    assertLeyyoError(
      await post(broken, { 'content-type': 'application/json', 'content-encoding': 'gzip' }),
      'leyyo.http.InvalidBodyError',
    );
    // The hook replaces the parsers only while the framework builds its server.
    const framework = createRequire(import.meta.url).resolve('@google-cloud/functions-framework');
    const parsers = createRequire(framework)('body-parser') as Record<string, { name: string }>;
    assert.equal(parsers['json']?.name, 'json');
    assert.equal(parsers['raw']?.name, 'raw');
  });
});
