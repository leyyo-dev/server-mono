import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import {
  catalog,
  DeveloperError,
  Fqn,
  Input,
  Lazy,
  lazyRecords,
  logger,
  Output,
  provider,
  testResets,
  type LazyRecord,
} from '@leyyo/core';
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
  catalog.$testReset();
  logger.$testReset();
  await testResets.$testRun();
});

/** The record `leyyo extract` writes for a lazy controller of one `POST` route under `path`. */
const recordOf = (
  fqn: string,
  path: string,
  route: Readonly<Record<string, unknown>>,
  more: Partial<LazyRecord> & { readonly define?: () => unknown } = {},
): { loads: number } => {
  const counter = { loads: 0 };
  const { define, ...rest } = more;
  const data = {
    options: { path },
    routes: [{ member: 'post', method: 'POST', path, version: 1, ...route }],
  };
  lazyRecords.register({
    fqn,
    kind: 'controller',
    file: `src/${path.slice(1)}.controller.ts`,
    data,
    hash: lazyRecords.hashOf('controller', data),
    load: () => {
      counter.loads++;
      define?.();
      return Promise.resolve();
    },
    ...rest,
  });
  return counter;
};

/** The stale-record warnings about the FQN among the captured lines. */
const staleOf = (lines: ReturnType<typeof logger.$testCapture>, fqn: string): number =>
  lines.filter(
    (l) => l.error?.code === 'leyyo.core.lazy.stale.record' && l.error.params?.['fqn'] === fqn,
  ).length;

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

  test('[server-t634] a lazy controller reads its body within the limit of its record until its class loads, then within its class`s; a class that declares another is a stale record', async () => {
    const lines = logger.$testCapture();
    const post = (
      memory: MemoryHttpProvider,
      path: string,
      bytes: number,
    ): ReturnType<MemoryHttpProvider['dispatch']> =>
      memory.dispatch({
        method: 'POST',
        path,
        query: {},
        headers: { 'content-type': 'application/json' },
        bodySource: jsonOf(bytes),
      });
    /** A lazy controller of `@BodyLimit(bytes)` on its class, as its module defines it. */
    const define = (fqn: string, path: string, bytes: number) => (): unknown => {
      @Fqn(fqn)
      @Lazy()
      @Controller({ path })
      @BodyLimit(bytes)
      class LazyNoteController {
        @Post()
        @Input('unknown')
        @Output('leyyo.core.Integer')
        @Status(200)
        post(input: unknown): number {
          return JSON.stringify(input).length;
        }
      }
      return LazyNoteController;
    };
    const fresh = 'server-test.body-limit.FreshNoteController';
    const stale = 'server-test.body-limit.StaleNoteController';
    const old = 'server-test.body-limit.OldNoteController';
    recordOf(fresh, '/fresh', { bodyLimitBytes: 500 }, { define: define(fresh, '/fresh', 500) });
    // `leyyo extract` was not run after the limit of the class went down to 50.
    const staleLoads = recordOf(
      stale,
      '/stale',
      { bodyLimitBytes: 500 },
      { define: define(stale, '/stale', 50) },
    );
    // Written before leyyo extract recorded the limit: the server's limits until the class loads.
    const oldLoads = recordOf(old, '/old', {}, { define: define(old, '/old', 500) });
    const memory = MemoryHttpProvider.create().http({ bodyLimitBytes: 20 }).attach();
    httpServer.mount({ controllers: [] });

    // Before the load: past the server's 20 bytes, within the record's 500.
    testMatch.like(await post(memory, '/fresh', 300), { status: 200, body: 300 });
    testMatch.like(await post(memory, '/stale', 300), { status: 200, body: 300 });
    assert.equal(staleLoads.loads, 1);
    assert.equal(staleOf(lines, fresh), 0);
    assert.equal(staleOf(lines, stale), 1);
    // Loaded: the class's limit holds.
    testMatch.like(await post(memory, '/stale', 300), {
      status: 413,
      body: { name: 'leyyo.http.BodyTooLargeError', params: { limitBytes: 50 } },
    });
    assert.equal((await post(memory, '/fresh', 300)).status, 200);

    testMatch.like(await post(memory, '/old', 300), {
      status: 413,
      body: { params: { limitBytes: 20 } },
    });
    // The body is refused before the handler: the class is not loaded for it.
    assert.equal(oldLoads.loads, 0);
  });

  test('[server-t635] an isolated controller reads its body within the limit of its record; a recorded limit that is no whole number from 1 stops the mount', async () => {
    const url = new URL('./fixtures-isolated/report.controller.ts', import.meta.url).href;
    const counter = recordOf(
      'server-test.body-limit.IsolatedNoteController',
      '/isolated',
      { bodyLimitBytes: 8 },
      { url, isolated: true },
    );
    const memory = MemoryHttpProvider.create().http({ bodyLimitBytes: 1000 }).attach();
    httpServer.mount({ controllers: [] });
    // Refused on the main thread, before any worker starts.
    testMatch.like(
      await memory.dispatch({
        method: 'POST',
        path: '/isolated',
        query: {},
        headers: { 'content-type': 'application/json' },
        bodySource: jsonOf(9),
      }),
      { status: 413, body: { params: { limitBytes: 8 } } },
    );
    assert.equal(counter.loads, 0);

    await httpServer.close();
    httpServer.$testReset();
    provider.$testClear('http-server');
    catalog.$testReset();
    recordOf('server-test.body-limit.WrongNoteController', '/wrong', { bodyLimitBytes: 1.5 });
    MemoryHttpProvider.create().attach();
    const error = testTool.errorOf(() => httpServer.mount({ controllers: [] }));
    assert.ok(error instanceof DeveloperError);
    assert.equal(error.code, 'leyyo.http.invalid-body-limit');
  });
});
