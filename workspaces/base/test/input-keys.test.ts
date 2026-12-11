// The input of a route whose body has many keys (common-1727): the body is not copied before the
// input pipeline lists its keys, and a body past `INPUT_MAX_KEYS` is refused at `$`.
import { afterEach, describe, test } from 'vitest';
import { config, Field, Input, Output, provider } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { Body, Path, Post, Put } from '@leyyo/common-http';
import { Controller, httpServer, MemoryHttpProvider } from '@leyyo/server';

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
