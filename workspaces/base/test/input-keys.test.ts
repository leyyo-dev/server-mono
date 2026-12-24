// The input of a route whose body has many keys (common-1727): the body is not copied before the
// input pipeline lists its keys, and a body past `INPUT_MAX_KEYS` is refused at `$`.
import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, Field, Input, Output, provider, RawInput } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { Body, Path, Post, Put } from '@leyyo/common-http';
import {
  Controller,
  httpServer,
  InvalidBodyError,
  MemoryHttpProvider,
  readBody,
  type BodyLimits,
  type HttpProviderRoute,
} from '@leyyo/server';

class NoteDto {
  @Body()
  @Field('leyyo.core.PlainText')
  title!: string;
}

class NoteChangeDto {
  @Path()
  @Field('leyyo.core.Integer')
  noteId!: number;
  @Body()
  @Field('leyyo.core.PlainText')
  title!: string;
}

@Controller({ path: '/notes' })
class NoteController {
  @Post()
  @Input(NoteDto)
  @Output(NoteDto)
  create(note: NoteDto): NoteDto {
    return note;
  }

  @Put('/:noteId')
  @Input(NoteChangeDto)
  @Output(NoteChangeDto)
  change(note: NoteChangeDto): NoteChangeDto {
    return note;
  }

  @Post('/raw')
  @RawInput()
  @Output('unknown')
  raw(body: unknown): unknown {
    return body;
  }
}

afterEach(() => {
  config.$testReset();
  httpServer.$testReset();
  provider.$testClear('http-server');
});

/** A body of `count` keys besides `title`. */
const manyKeys = (count: number): Record<string, unknown> => ({
  title: 'note',
  ...Object.fromEntries(Array.from({ length: count }, (_, index) => [`k${String(index)}`, index])),
});

function serve(): MemoryHttpProvider {
  config.load({ sources: [testTool.source({ INPUT_MAX_KEYS: '5' }, 'env')] });
  const memory = MemoryHttpProvider.create().attach();
  httpServer.mount({ controllers: [NoteController] });
  return memory;
}

describe('the keys of an input', () => {
  test('[server-t580] a body of more keys than INPUT_MAX_KEYS is refused at $; one within takes its fields', async () => {
    const memory = serve();
    testMatch.like(await memory.inject({ method: 'POST', path: '/notes', body: manyKeys(5) }), {
      status: 422,
      body: {
        name: 'leyyo.core.ValidationError',
        items: [{ params: { path: '$', reason: 'more than 5 keys' } }],
      },
    });
    const created = await memory.inject({ method: 'POST', path: '/notes', body: manyKeys(2) });
    testMatch.like(created, { status: 201 });
    testMatch.same(created.body, { title: 'note' });
  });

  test('[server-t581] with a path field: a body past the limit is refused at $ uncopied, the path wins within it', async () => {
    const memory = serve();
    testMatch.like(await memory.inject({ method: 'PUT', path: '/notes/7', body: manyKeys(6) }), {
      status: 422,
      body: { items: [{ params: { path: '$', reason: 'more than 5 keys' } }] },
    });
    const changed = await memory.inject({
      method: 'PUT',
      path: '/notes/7',
      body: { noteId: 99, title: 'note' },
    });
    testMatch.like(changed, { status: 200 });
    testMatch.same(changed.body, { noteId: 7, title: 'note' });
  });
});

/** The limits of a JSON body of a route that takes at most `rootKeyLimit` keys. */
const limitsOf = (rootKeyLimit?: number): BodyLimits => ({
  bodyLimitBytes: 4_194_304,
  uploadLimitBytes: 4_194_304,
  ...(rootKeyLimit === undefined ? {} : { rootKeyLimit }),
});

/** A JSON body of `count` keys, in the shortest names. */
const keysText = (count: number, head = '"title":"note"'): string =>
  `{${head}${Array.from({ length: count }, (_, i) => `,"${i.toString(36)}":1`).join('')}}`;

const JSON_TYPE = { 'content-type': 'application/json' };

describe('the keys of a JSON body before it is parsed (nvl-1018)', () => {
  test('[server-t718] a large body past the key limit of its route is not parsed: a stand-in of limit + 1 keys, the bytes kept', async () => {
    const text = keysText(100_000);
    const read = await readBody(Buffer.from(text), JSON_TYPE, limitsOf(1000));
    const body = read.body as Record<string, unknown>;
    assert.equal(Object.keys(body).length, 1001);
    assert.equal(body['title'], null);
    assert.equal(Buffer.from(read.raw ?? new Uint8Array()).toString('utf8'), text);
    // Within the limit, without one, and below the size the scan starts at: parsed as it is.
    const within = keysText(900, `"title":"${'x'.repeat(70_000)}"`);
    const parsed = await readBody(Buffer.from(within), JSON_TYPE, limitsOf(1000));
    assert.equal(Object.keys(parsed.body as object).length, 901);
    assert.equal((parsed.body as Record<string, unknown>)['0'], 1);
    const free = await readBody(Buffer.from(text), JSON_TYPE, limitsOf());
    assert.equal(Object.keys(free.body as object).length, 100_001);
    const small = await readBody(Buffer.from(keysText(10)), JSON_TYPE, limitsOf(3));
    assert.equal(Object.keys(small.body as object).length, 11);
  });

  test('[server-t719] the scan counts distinct root keys as JSON reads them: repeats once, escapes decoded, nested keys and texts not at all', async () => {
    const limits = limitsOf(3);
    const pad = `"pad":"${'x'.repeat(5000)}"`;
    // Repeated and escaped names are one key each, as JSON.parse makes them.
    const repeated = `{${pad},"a":1,"a":2,"\\u0061":3,"b":{"c":1,"d":2,"e":3,"f":4},"g":["h","i:j,k"]}`;
    const kept = await readBody(Buffer.from(repeated), JSON_TYPE, limitsOf(4));
    testMatch.same(Object.keys(kept.body as object), ['pad', 'a', 'b', 'g']);
    assert.equal((kept.body as Record<string, unknown>)['a'], 3);
    const past = await readBody(Buffer.from(`{${pad},"a":1,"b":2,"c\\"d":3}`), JSON_TYPE, limits);
    testMatch.same(Object.keys(past.body as object), ['pad', 'a', 'b', 'c"d']);
    assert.equal((past.body as Record<string, unknown>)['a'], null);
    // A root that is no object, and a key whose escape is broken, are parsed as they are.
    const list = await readBody(Buffer.from(`[${'1,'.repeat(5000)}1]`), JSON_TYPE, limits);
    assert.equal((list.body as unknown[]).length, 5001);
    await assert.rejects(
      readBody(Buffer.from(`{${pad},"\\x":4,"a":1,"b":2,"c":3}`), JSON_TYPE, limits),
      InvalidBodyError,
    );
  });

  test('[server-t720] a route tells its key limit only when every version surely refuses past it', () => {
    const routes = new Map<string, HttpProviderRoute>();
    const add = vi.spyOn(MemoryHttpProvider.prototype, 'addRoute');
    onTestFinished(() => {
      add.mockRestore();
    });
    add.mockImplementation((route: HttpProviderRoute) => {
      routes.set(`${route.method} ${route.path}`, route);
    });
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [NoteController] });
    assert.ok(memory);
    // Before the config is loaded the server knows no limit.
    assert.equal(routes.get('POST /notes')?.rootKeyLimit, undefined);
    config.load({ sources: [testTool.source({ INPUT_MAX_KEYS: '5' }, 'env')] });
    assert.equal(routes.get('POST /notes')?.rootKeyLimit, 5);
    assert.equal(routes.get('PUT /notes/:noteId')?.rootKeyLimit, 6);
    assert.equal(routes.get('POST /notes/raw')?.rootKeyLimit, undefined);
  });
});
