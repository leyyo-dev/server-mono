import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import {
  callLanguage,
  ConflictError,
  defineNamespace,
  ErrorDef,
  errorI18n,
  Field,
  Input,
  languagePolicy,
  type ErrorI18nSource,
  Output,
  provider,
} from '@leyyo/core';
import { Get, Path, Post } from '@leyyo/common-http';
import { Public } from '@leyyo/security';
import { Controller, httpPrefer, httpServer } from '@leyyo/server';
import { memoryServer } from './fixtures.ts';

/** The FQN prefix of the errors of this test file. */
const FQN = defineNamespace('test.call-after');

@ErrorDef(FQN, { message: 'Order {{orderId}} is locked' })
class OrderLockedError extends ConflictError {}

class LangDto {
  @Path()
  @Field('leyyo.core.PlainText')
  lang!: string;
}

/** Every handler sets the call's language as a caller middleware would. */
@Controller({ path: '/notes' })
@Public()
class NoteController {
  /** Waits a turn after it set the language, so two calls overlap. */
  @Post('/:lang')
  @Input(LangDto)
  @Output('string')
  async create(input: LangDto): Promise<string> {
    callLanguage.set(input.lang);
    await new Promise((resolve) => setTimeout(resolve, input.lang === 'tr' ? 15 : 1));
    return input.lang;
  }

  /** Applies a preference itself. */
  @Post('/:lang/queued')
  @Input(LangDto)
  @Output('string')
  queue(input: LangDto): string {
    callLanguage.set(input.lang);
    httpPrefer.apply('respond-async');
    return input.lang;
  }

  @Get('/:lang/items')
  @Input(LangDto)
  @Output('string')
  items(input: LangDto): AsyncIterable<string> {
    // Before the stream is made: the head of the answer is written before its first item is read.
    callLanguage.set(input.lang);
    return (async function* (): AsyncGenerator<string> {
      await Promise.resolve();
      yield 'first';
      yield 'second';
    })();
  }

  @Get('/:lang/locked')
  @Input(LangDto)
  @Output('undefined')
  locked(input: LangDto): Promise<void> {
    callLanguage.set(input.lang);
    return Promise.reject(new OrderLockedError({ orderId: 5 }));
  }
}

const TRANSLATIONS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  tr: { 'test.call-after.OrderLockedError': 'Sipariş {{orderId}} kilitli' },
};
const TEXTS: ErrorI18nSource = { text: (key, locale) => TRANSLATIONS[locale]?.[key] };

afterEach(() => {
  errorI18n.$testReset();
  callLanguage.$testReset();
  languagePolicy.$testReset();
  httpServer.$testReset();
  provider.$testClear('http-server');
});

// What a call leaves in its context for its answer (the language a middleware set, the
// preferences of `Prefer`) is read by the core when the call ends (`after` of `invoke`,
// server-532), not in a second run of the context: it must reach the answer as before.
describe('what a call left in its context reaches its answer', () => {
  test('[server-t704] a plain answer says the language the call set and the preferences it applied; two calls at once keep their own', async () => {
    const memory = memoryServer([NoteController]);
    const [slow, fast] = await Promise.all([
      memory.inject({
        method: 'POST',
        path: '/orders-api/notes/tr',
        headers: { prefer: 'return=minimal' },
      }),
      memory.inject({ method: 'POST', path: '/orders-api/notes/de' }),
    ]);
    assert.equal(slow.status, 201);
    assert.equal(slow.body, undefined);
    assert.equal(slow.headers['Content-Language'], 'tr');
    assert.equal(slow.headers['Preference-Applied'], 'return=minimal');
    assert.ok(String(slow.headers['Vary']).includes('Accept-Language'));
    assert.ok(String(slow.headers['Vary']).includes('Prefer'));
    assert.equal(fast.body, 'de');
    assert.equal(fast.headers['Content-Language'], 'de');
    assert.equal(fast.headers['Preference-Applied'], undefined);
    const queued = await memory.inject({
      method: 'POST',
      path: '/orders-api/notes/fr/queued',
      headers: { prefer: 'respond-async' },
    });
    assert.equal(queued.body, 'fr');
    assert.equal(queued.headers['Content-Language'], 'fr');
    assert.equal(queued.headers['Preference-Applied'], 'respond-async');
  });

  test('[server-t705] a streamed answer says the language the call set before it made its stream, and its items come', async () => {
    const memory = memoryServer([NoteController]);
    const reply = await memory.inject({ method: 'GET', path: '/orders-api/notes/tr/items' });
    assert.equal(reply.status, 200);
    assert.equal(reply.headers['Content-Language'], 'tr');
    assert.ok(String(reply.headers['Vary']).includes('Accept-Language'));
    assert.equal(reply.headers['Preference-Applied'], undefined);
    // The memory server reads the stream to its end.
    assert.equal(reply.body, '"first"\n"second"\n');
  });

  test("[server-t706] an error of the handler is answered in the call's language, without the headers of a success", async () => {
    errorI18n.use(TEXTS);
    const memory = memoryServer([NoteController]);
    const reply = await memory.inject({
      method: 'GET',
      path: '/orders-api/notes/tr/locked',
      headers: { 'correlation-id': 'after-1', prefer: 'return=minimal' },
    });
    assert.equal(reply.status, 409);
    assert.equal(reply.headers['Content-Language'], 'tr');
    assert.equal(reply.headers['Correlation-Id'], 'after-1');
    assert.equal(reply.headers['Preference-Applied'], undefined);
    assert.equal((reply.body as { message?: string }).message, 'Sipariş 5 kilitli');
  });

  test('[server-t707] a call that fails in prepare (its deadline passed) and a refused one (no such version) answer their error with the correlation id, and the next call is whole', async () => {
    const memory = memoryServer([NoteController]);
    const late = await memory.inject({
      method: 'POST',
      path: '/orders-api/notes/tr',
      headers: { 'request-timeout': '0', 'correlation-id': 'after-2', prefer: 'return=minimal' },
    });
    assert.equal(late.status, 504);
    assert.equal(late.headers['Correlation-Id'], 'after-2');
    assert.equal(late.headers['Content-Language'], undefined);
    assert.equal(late.headers['Preference-Applied'], undefined);
    const refused = await memory.inject({
      method: 'POST',
      path: '/orders-api/notes/tr',
      headers: {
        accept: 'application/json; version=9',
        'correlation-id': 'after-3',
        prefer: 'return=minimal',
      },
    });
    assert.equal(refused.status, 406);
    assert.equal(refused.headers['Correlation-Id'], 'after-3');
    assert.equal(refused.headers['Content-Language'], undefined);
    assert.equal(refused.headers['Preference-Applied'], undefined);
    const next = await memory.inject({
      method: 'POST',
      path: '/orders-api/notes/de',
      headers: { prefer: 'return=minimal' },
    });
    assert.equal(next.status, 201);
    assert.equal(next.headers['Content-Language'], 'de');
    assert.equal(next.headers['Preference-Applied'], 'return=minimal');
  });
});
