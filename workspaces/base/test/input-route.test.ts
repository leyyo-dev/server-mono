// What the unit tests of the casts prove (common-t1098, common-t1102), proven again through a
// route: the query and the body as a client sends them, read and cast by the server (common-1392).
import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import { config, Field, Fqn, Input, Output, pipeline, provider, testResets } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { Body, Get, Post, Query } from '@leyyo/common-http';
import { Controller, httpServer } from '@leyyo/server';
import { memoryServer } from './fixtures.ts';

class FilterQuery {
  @Query()
  @Field('boolean | undefined')
  active?: boolean;
}

class NoteDto {
  @Body()
  @Field('string | undefined')
  title?: string;
  @Body()
  @Field('string | null')
  note!: string | null;
}

@Fqn('test.input-route.InputController')
@Controller({ path: '/input' })
class InputController {
  @Get('/filter')
  @Input(FilterQuery)
  @Output('string')
  filter(input: FilterQuery): string {
    return JSON.stringify({ active: input.active, type: typeof input.active });
  }

  @Post('/note')
  @Input(NoteDto)
  @Output('string')
  note(input: NoteDto): string {
    return JSON.stringify({
      hasTitle: 'title' in input,
      title: input.title ?? 'none',
      note: input.note,
    });
  }
}

afterEach(async () => {
  pipeline.$testReset();
  httpServer.$testReset();
  provider.$testClear('http-server');
  config.$testReset();
  await testResets.$testRun();
});

describe('input through a route (common-1392)', () => {
  test('[server-t596] ?active=false reaches the handler as false, never as Boolean("false")', async () => {
    const memory = memoryServer([InputController]);
    const read = async (query: string): Promise<unknown> => {
      const reply = await memory.inject({
        method: 'GET',
        path: `/orders-api/input/filter${query}`,
      });
      assert.equal(reply.status, 200, JSON.stringify(reply.body));
      return JSON.parse(reply.body as string);
    };
    testMatch.same(await read('?active=false'), { active: false, type: 'boolean' });
    testMatch.same(await read('?active=0'), { active: false, type: 'boolean' });
    testMatch.same(await read('?active=true'), { active: true, type: 'boolean' });
    testMatch.same(await read(''), { type: 'undefined' });
    const refused = await memory.inject({
      method: 'GET',
      path: '/orders-api/input/filter?active=maybe',
    });
    assert.equal(refused.status, 422);
  });

  test('[server-t597] null sent for a T | undefined field means no value; a T | null field keeps null', async () => {
    const memory = memoryServer([InputController]);
    const reply = await memory.inject({
      method: 'POST',
      path: '/orders-api/input/note',
      headers: { 'content-type': 'application/json' },
      rawBody: '{"title":null,"note":null}',
    });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    const body = JSON.parse(reply.body as string) as Record<string, unknown>;
    assert.equal(body['title'], 'none');
    assert.equal(body['note'], null);
    // A required T | null field that is missing is refused; null is a value, a hole is not.
    const missing = await memory.inject({
      method: 'POST',
      path: '/orders-api/input/note',
      headers: { 'content-type': 'application/json' },
      rawBody: '{"title":"x"}',
    });
    assert.equal(missing.status, 422);
  });
});
