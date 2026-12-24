// A JSON body of many keys on a real server (nvl-1018): one past the key limit of its route is
// refused before it is parsed, with the answer the input pipeline gives a parsed one.
import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import { config, Field, Input, Output, provider } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { Body, Post } from '@leyyo/common-http';
import { Controller, httpServer } from '@leyyo/server';
import { NodeHttpProvider } from '@leyyo/server-node';

class NoteDto {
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
}

afterEach(async () => {
  await httpServer.close();
  httpServer.$testReset();
  provider.$testClear('http-server');
  config.$testReset();
});

/** A JSON body of the note with `count` more keys, in the shortest names. */
const keysText = (count: number): string =>
  `{"title":"note"${Array.from({ length: count }, (_, i) => `,"${i.toString(36)}":1`).join('')}}`;

/** The answer without what differs between two calls. */
async function answerOf(origin: string, body: string): Promise<[number, unknown]> {
  const res = await fetch(`${origin}/notes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });
  const json = (await res.json()) as Record<string, unknown>;
  delete json['time'];
  delete json['correlation'];
  return [res.status, json];
}

describe('many keys of a JSON body', () => {
  test('[server-t721] a body of 100,000 keys gets the answer of one just past the limit, and one within is taken', async () => {
    config.load({ sources: [testTool.source({}, 'env')] });
    const server = NodeHttpProvider.create().http({ port: 0, host: '127.0.0.1' }).attach();
    httpServer.mount({ controllers: [NoteController] });
    const { port } = await server.listen();
    const origin = `http://127.0.0.1:${String(port)}`;
    const huge = await answerOf(origin, keysText(100_000));
    const past = await answerOf(origin, keysText(1000));
    testMatch.same(huge, past);
    testMatch.like(huge, [
      422,
      {
        name: 'leyyo.core.ValidationError',
        items: [{ params: { path: '$', reason: 'more than 1000 keys' } }],
      },
    ]);
    const within = await answerOf(origin, keysText(999));
    assert.equal(within[0], 201);
    testMatch.same(within[1], { title: 'note' });
  });
});
