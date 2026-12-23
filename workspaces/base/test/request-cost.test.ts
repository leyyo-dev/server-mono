import { strict as assert } from 'node:assert';
import { afterEach, beforeAll, describe, test } from 'vitest';
import { NoInput, Output, provider, type HandlerContext } from '@leyyo/core';
import { Get } from '@leyyo/common-http';
import {
  Controller,
  HTTP_RESPONSE,
  HttpRouter,
  httpServer,
  MemoryHttpProvider,
  parseQuery,
  replyHeaders,
  type HttpProviderRoute,
  type HttpRequest,
} from '@leyyo/server';
import { memoryServer } from './fixtures.ts';
import type { LoopWatch } from '../src/server/loop-watch.ts';

/** Under `dist` the package is the built copy, and a source module beside it is another one. */
const IS_DIST = process.env['LEYYO_TEST_MODE'] === 'dist';
/** The loop watch of the server under test: an internal module, read from the source only. */
let loopWatch: LoopWatch;
beforeAll(async () => {
  if (!IS_DIST) {
    ({ loopWatch } = await import('../src/server/loop-watch.ts'));
  }
});

const route = (path: string): HttpProviderRoute => ({
  method: 'GET',
  path,
  handle: () => Promise.resolve({ status: 204, headers: {}, body: undefined }),
});

@Controller({ path: '/answers' })
class AnswerController {
  /** Takes the setters off the response, as a helper that is handed them would. */
  @Get('/taken')
  @NoInput()
  @Output('string')
  taken(_input: unknown, ctx?: HandlerContext): string {
    const response = ctx?.find(HTTP_RESPONSE);
    if (response !== undefined) {
      // eslint-disable-next-line @typescript-eslint/unbound-method -- the test is that they work unbound
      const { setStatus, setHeader, setCookie } = response;
      setStatus(202);
      setHeader('Answer-Kind', 'taken');
      setCookie('seen', '1', { path: '/' });
    }
    return 'taken';
  }

  /** Sets nothing of its answer. */
  @Get('/plain')
  @NoInput()
  @Output('string')
  plain(): string {
    return 'plain';
  }
}

afterEach(() => {
  httpServer.$testReset();
  provider.$testClear('http-server');
});

// The cuts of the fixed cost of a request (server-532) and of a route at start (server-533): what
// they must leave as it was.
describe('the cost cuts of a request leave its behaviour', () => {
  test('[server-t694] the match cache keeps a path that is asked again while 1,500 other paths come, and drops one that is not', () => {
    const router = new HttpRouter();
    router.add(route('/parts/:partId'));
    const kept = router.match('GET', '/parts/kept');
    const dropped = router.match('GET', '/parts/dropped');
    assert.ok(kept !== undefined && dropped !== undefined);
    // A cached match is the same object; below half of the cache nothing is reordered.
    assert.equal(router.match('GET', '/parts/kept'), kept);
    for (let index = 0; index < 1_500; index++) {
      router.match('GET', `/parts/p${String(index)}`);
      if (index % 100 === 0) {
        assert.equal(router.match('GET', '/parts/kept'), kept);
      }
    }
    assert.equal(router.match('GET', '/parts/kept'), kept);
    // Found again, as a new match: the old one left the cache.
    const again = router.match('GET', '/parts/dropped');
    assert.notEqual(again, dropped);
    assert.deepEqual(again?.params, { partId: 'dropped' });
  });

  test('[server-t695] a route added to two routers is matched by both, each with its own order', () => {
    const one = route('/parts/:partId');
    const fixed = route('/parts/top');
    const first = new HttpRouter();
    const second = new HttpRouter();
    first.add(one);
    second.add(fixed);
    second.add(one);
    first.add(fixed);
    for (const router of [first, second]) {
      assert.equal(router.match('GET', '/parts/top')?.route, fixed);
      assert.equal(router.match('GET', '/parts/7')?.route, one);
      assert.deepEqual(router.match('GET', '/parts/7')?.params, { partId: '7' });
    }
  });

  test('[server-t696] no query is an empty object of its own for every caller', () => {
    const first = parseQuery('');
    assert.deepEqual(first, {});
    (first as Record<string, string>)['added'] = 'x';
    assert.deepEqual(parseQuery(''), {});
  });

  test('[server-t697] inject gives the header names in lowercase and cuts the path at its first question mark', async () => {
    const memory = MemoryHttpProvider.create().attach();
    let seen: HttpRequest | undefined;
    httpServer.addRoute({
      method: 'GET',
      path: '/hooks',
      handle: (request: HttpRequest) => {
        seen = request;
        return Promise.resolve({ status: 204, headers: {}, body: undefined });
      },
    });
    await memory.inject({
      method: 'GET',
      path: '/hooks?tag=a&tag=b?rest',
      headers: { 'X-Hook-Kind': 'Test', accept: 'text/plain' },
      query: { limit: '5' },
    });
    assert.equal(seen?.path, '/hooks');
    assert.deepEqual(seen.headers, { 'x-hook-kind': 'Test', accept: 'text/plain' });
    assert.deepEqual(seen.query, { tag: ['a', 'b'], limit: '5' });
    await memory.inject({ method: 'GET', path: '/hooks' });
    assert.deepEqual(seen.headers, {});
    assert.deepEqual(seen.query, {});
  });

  test('[server-t698] replyHeaders copies the headers: a list as an array of its own, each name an own property', () => {
    const cookies: readonly string[] = ['a=1', 'b=2'];
    const given = Object.defineProperty(
      { 'Content-Language': 'en', 'Set-Cookie': cookies },
      '__proto__',
      { value: 'own', enumerable: true },
    );
    const headers = replyHeaders({ status: 200, headers: given, body: undefined });
    assert.deepEqual(Object.keys(headers), ['Content-Language', 'Set-Cookie', '__proto__']);
    assert.deepEqual(headers['Set-Cookie'], ['a=1', 'b=2']);
    assert.notEqual(headers['Set-Cookie'], cookies);
    assert.equal(Object.getOwnPropertyDescriptor(headers, '__proto__')?.value, 'own');
    assert.equal(Object.getPrototypeOf(headers), Object.prototype);
  });

  test('[server-t699] the setters of HTTP_RESPONSE work when they are taken off the object; a handler that sets nothing answers plain', async () => {
    const memory = memoryServer([AnswerController], null);
    const taken = await memory.inject({ method: 'GET', path: '/answers/taken' });
    assert.equal(taken.status, 202);
    assert.equal(taken.body, 'taken');
    assert.equal(taken.headers['Answer-Kind'], 'taken');
    assert.deepEqual(taken.headers['Set-Cookie'], ['seen=1; Path=/']);
    const plain = await memory.inject({ method: 'GET', path: '/answers/plain' });
    assert.equal(plain.status, 200);
    assert.equal(plain.headers['Set-Cookie'], undefined);
    assert.equal(plain.headers['Answer-Kind'], undefined);
  });

  // The watch is not part of the package's API, so the built package is not asked for it.
  test.skipIf(IS_DIST)(
    '[server-t700] the loop watch counts no route while it is off, counts while it runs, and drops what it counted when it stops',
    () => {
      loopWatch.stop();
      loopWatch.enter('GET /parts');
      assert.equal(loopWatch.running.size, 0);
      loopWatch.start(1_000);
      // The call that entered before the start leaves without a count below zero.
      loopWatch.leave('GET /parts');
      loopWatch.enter('GET /parts');
      loopWatch.enter('GET /parts');
      loopWatch.enter('GET /parts/:partId');
      assert.deepEqual(
        [...loopWatch.running],
        [
          ['GET /parts', 2],
          ['GET /parts/:partId', 1],
        ],
      );
      loopWatch.leave('GET /parts');
      loopWatch.leave('GET /parts/:partId');
      assert.deepEqual([...loopWatch.running], [['GET /parts', 1]]);
      loopWatch.stop();
      assert.equal(loopWatch.running.size, 0);
      loopWatch.leave('GET /parts');
      loopWatch.start(1_000);
      assert.equal(loopWatch.running.size, 0);
      loopWatch.stop();
    },
  );
});
