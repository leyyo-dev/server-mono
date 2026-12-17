import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import { DeveloperError, Input, Output, provider } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { BodyLimit, Post, Status, Version } from '@leyyo/common-http';
import { Controller, httpServer, MemoryHttpProvider } from '@leyyo/server';

/** The versions of one route, each with a body limit of its own. */
@Controller({ path: '/notes' })
class NoteController {
  @Post()
  @BodyLimit(50)
  @Input('unknown')
  @Output('leyyo.core.Integer')
  @Status(200)
  first(input: unknown): number {
    return JSON.stringify(input).length;
  }

  @Post()
  @Version(2)
  @BodyLimit(500)
  @Input('unknown')
  @Output('leyyo.core.Integer')
  @Status(200)
  second(input: unknown): number {
    return JSON.stringify(input).length;
  }
}

/** A JSON text of `length` bytes. */
const jsonOf = (length: number): Uint8Array =>
  new TextEncoder().encode(JSON.stringify('n'.repeat(length - 2)));

afterEach(async () => {
  await httpServer.close();
  httpServer.$testReset();
  provider.$testClear('http-server');
});

describe('the body limit of a route (server-395)', () => {
  test('[server-t631] a route added with a body limit reads its body within it; a limit that is no whole number from 1 is refused', async () => {
    const memory = MemoryHttpProvider.create().http({ bodyLimitBytes: 1000 }).attach();
    const route = {
      method: 'POST' as const,
      handle: () => Promise.resolve({ status: 200, headers: {}, body: 'ok' }),
    };
    for (const wrong of [0, -5, 1.5, Number.NaN]) {
      const error = testTool.errorOf(() => {
        httpServer.addRoute({ ...route, path: '/wrong', bodyLimitBytes: wrong });
      });
      assert.ok(error instanceof DeveloperError);
      assert.equal(error.code, 'leyyo.http.invalid-body-limit');
    }
    httpServer.addRoute({ ...route, path: '/hooks', bodyLimitBytes: 8 });
    const post = (bytes: number): ReturnType<MemoryHttpProvider['dispatch']> =>
      memory.dispatch({
        method: 'POST',
        path: '/hooks',
        query: {},
        headers: { 'content-type': 'application/json' },
        bodySource: jsonOf(bytes),
      });
    assert.equal((await post(8)).status, 200);
    const refused = await post(9);
    assert.equal(refused.status, 413);
    testMatch.like(refused.body, {
      name: 'leyyo.http.BodyTooLargeError',
      params: { limitBytes: 8 },
    });
  });

  test('[server-t632] the versions of one route read their body within the largest limit among them', async () => {
    const memory = MemoryHttpProvider.create().http({ bodyLimitBytes: 20 }).attach();
    httpServer.mount({ controllers: [NoteController] });
    const post = (bytes: number, version: number): ReturnType<MemoryHttpProvider['dispatch']> =>
      memory.dispatch({
        method: 'POST',
        path: '/notes',
        query: {},
        headers: { 'content-type': `application/json; version=${String(version)}` },
        bodySource: jsonOf(bytes),
      });
    const second = await post(300, 2);
    assert.equal(second.status, 200);
    assert.equal(second.body, 300);
    // The body is read before its version is picked: version 1 reads within 500 bytes too.
    assert.equal((await post(300, 1)).status, 200);
    assert.equal((await post(600, 2)).status, 413);
  });
});
