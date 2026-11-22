import { strict as assert } from 'node:assert';
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, test, vi } from 'vitest';
import {
  config,
  Field,
  Fqn,
  Input,
  provider,
  testResets,
  type DeveloperError,
  type ErrorResponse,
  Output,
} from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { Get, Path, Query } from '@leyyo/common-http';
import { dataProtection, keyRing } from '@leyyo/protect';
import { MemoryKeyStore } from '@leyyo/protect/testing';
import { veloPeople } from '@leyyo/test-velo';
import {
  Controller,
  httpServer,
  Signed,
  signedRoutes,
  type MemoryHttpProvider,
} from '@leyyo/server';
import { memoryServer } from './fixtures.ts';

const START = new Date('2026-11-18T10:00:00Z').getTime();
const zofia = veloPeople.find((p) => p.id === 'zofia-wojcik');
const EMAIL = zofia?.email ?? 'zofia.wojcik@mail.example';

/** The input of the unsubscribe link: the list in the path, the address in the query. */
class UnsubscribeDto {
  @Path() @Field('leyyo.core.PlainText') list!: string;
  @Query() @Field('leyyo.core.PlainText') email!: string;
}

@Fqn('velo.notification.NewsletterController')
@Controller({ path: '/newsletters' })
class NewsletterController {
  @Get('/:list/unsubscribe')
  @Signed()
  @Input(UnsubscribeDto)
  @Output('string')
  unsubscribe(input: UnsubscribeDto): string {
    return `${input.email} left ${input.list}`;
  }

  @Get('/:list')
  @Output('string')
  open(): string {
    return 'open';
  }
}

/** A memory server with the newsletter routes under `notification-api`, the key ring loaded. */
async function ready(): Promise<MemoryHttpProvider> {
  dataProtection.configure({ store: new MemoryKeyStore() });
  await keyRing.refresh();
  return memoryServer([NewsletterController], 'notification-api');
}

/** Follows a link (a path with its query) on the memory server. */
function follow(
  memory: MemoryHttpProvider,
  link: string,
): ReturnType<MemoryHttpProvider['inject']> {
  return memory.inject({ method: 'GET', path: link });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
  config.$testReset();
  config.load({
    sources: [
      testTool.source({
        PROTECT_MASTER_KEYS: randomBytes(32).toString('base64'),
      }),
    ],
  });
});

afterEach(async () => {
  vi.useRealTimers();
  await testResets.$testRun();
  httpServer.$testReset();
  provider.$testClear('http-server');
  config.$testReset();
});

describe('signed links', () => {
  test('[server-t263] a link to a route by its handler holds; its path and query stay readable', async () => {
    const memory = await ready();
    const link = signedRoutes.url([NewsletterController, 'unsubscribe'], {
      list: 'weekly',
      email: EMAIL,
    });
    assert.match(
      link,
      /^\/notification-api\/newsletters\/weekly\/unsubscribe\?email=zofia\.wojcik%40mail\.example&signature=[A-Za-z0-9_-]{51}$/,
    );
    const reply = await follow(memory, link);
    assert.equal(reply.status, 200);
    assert.equal(reply.body, `${EMAIL} left weekly`);
  });

  test('[server-t264] a route by its name, the FQN or the class name; a base URL makes it absolute', async () => {
    const memory = await ready();
    const byFqn = signedRoutes.url('velo.notification.NewsletterController.unsubscribe', {
      list: 'weekly',
      email: EMAIL,
    });
    const byName = signedRoutes.url(
      'NewsletterController.unsubscribe',
      { list: 'weekly', email: EMAIL },
      { baseUrl: 'https://api.velo.example/' },
    );
    assert.equal(`https://api.velo.example${byFqn}`, byName);
    config.$testReset();
    config.load({
      sources: [
        testTool.source({
          PROTECT_MASTER_KEYS: randomBytes(32).toString('base64'),
          SERVER_SIGNED_URL_BASE_URL: 'https://velo.example/gw',
        }),
      ],
    });
    const fromConfig = signedRoutes.url('NewsletterController.unsubscribe', {
      list: 'weekly',
      email: EMAIL,
    });
    assert.ok(fromConfig.startsWith('https://velo.example/gw/notification-api/newsletters/'));
    assert.equal((await follow(memory, byFqn)).status, 200);
  });

  test('[server-t265] the query is signed in canonical order, so the order of the call does not matter', async () => {
    const memory = await ready();
    const link = signedRoutes.url([NewsletterController, 'unsubscribe'], {
      list: 'weekly',
      tags: ['b', 'a b'],
      email: EMAIL,
      skipped: undefined,
    });
    const [path = '', search = ''] = link.split('?');
    assert.ok(search.startsWith('email=zofia.wojcik%40mail.example&tags=a%20b&tags=b&signature='));
    const parts = search.split('&');
    const reordered = `${path}?${[...parts].reverse().join('&')}`;
    assert.equal((await follow(memory, reordered)).status, 200);
    // `+` is a space in a query, like %20; a trailing slash is ignored like the router does.
    const plus = `${path}/?${search.replace('a%20b', 'a+b')}`;
    assert.equal((await follow(memory, plus)).status, 200);
  });

  test('[server-t266] a missing, changed or foreign signature is refused with 403', async () => {
    const memory = await ready();
    const link = signedRoutes.url([NewsletterController, 'unsubscribe'], {
      list: 'weekly',
      email: EMAIL,
    });
    const cases: [string, string, string][] = [
      ['no signature', link.replace(/&signature=.*$/, ''), 'UrlSignatureMissingError'],
      ['another address', link.replace('zofia.wojcik', 'jurgen'), 'UrlSignatureInvalidError'],
      ['another list', link.replace('/weekly/', '/daily/'), 'UrlSignatureInvalidError'],
      ['an added parameter', `${link}&list=all`, 'UrlSignatureInvalidError'],
      ['two signatures', `${link}&signature=x`, 'UrlSignatureInvalidError'],
      ['a cut signature', link.slice(0, -3), 'UrlSignatureInvalidError'],
    ];
    for (const [name, target, error] of cases) {
      const reply = await follow(memory, target);
      assert.equal(reply.status, 403, name);
      assert.equal((reply.body as ErrorResponse).name, `leyyo.http.${error}`, name);
    }
    // A signature of another purpose of the same ring is refused too.
    const foreign = dataProtection
      .forPurpose('velo.account.reset-link')
      .sign('/notification-api/newsletters/weekly/unsubscribe?email=zofia.wojcik%40mail.example');
    const reply = await follow(memory, `${link.replace(/signature=.*$/, '')}signature=${foreign}`);
    assert.equal((reply.body as ErrorResponse).name, 'leyyo.http.UrlSignatureInvalidError');
  });

  test('[server-t267] a link with an end is refused after it with its own error', async () => {
    const memory = await ready();
    const link = signedRoutes.url(
      [NewsletterController, 'unsubscribe'],
      { list: 'weekly', email: EMAIL },
      { ttlMs: 86_400_000 },
    );
    assert.equal((await follow(memory, link)).status, 200);
    vi.setSystemTime(START + 86_400_000);
    const reply = await follow(memory, link);
    assert.equal(reply.status, 403);
    const body = reply.body as ErrorResponse;
    assert.equal(body.name, 'leyyo.http.UrlSignatureExpiredError');
    assert.equal(body.params['expiredAt'], new Date(START + 86_400_000).toISOString());
  });

  test('[server-t268] links of a revoked key are refused; the keys rotate', async () => {
    const memory = await ready();
    const params = { list: 'weekly', email: EMAIL };
    const old = signedRoutes.url([NewsletterController, 'unsubscribe'], params);
    await keyRing.revoke(1, 'leaked in a log');
    const reply = await follow(memory, old);
    assert.equal((reply.body as ErrorResponse).name, 'leyyo.http.UrlSignatureInvalidError');
    const fresh = signedRoutes.url([NewsletterController, 'unsubscribe'], params);
    assert.equal((await follow(memory, fresh)).status, 200);
  });

  test('[server-t269] mistakes in making a link are developer errors', async () => {
    await ready();
    const codeOf = (run: () => unknown): string | undefined =>
      (testTool.errorOf(run) as DeveloperError | undefined)?.code;
    assert.equal(
      codeOf(() => signedRoutes.url([NewsletterController, 'open'], {})),
      'leyyo.http.signed-url.missing-param',
    );
    assert.equal(
      codeOf(() => signedRoutes.url('NewsletterController.missing', {})),
      'leyyo.http.signed-url.unknown-route',
    );
    assert.equal(
      codeOf(() =>
        signedRoutes.url([NewsletterController, 'open'], { list: 'weekly', signature: 'x' }),
      ),
      'leyyo.http.signed-url.reserved-param',
    );
    assert.equal(
      codeOf(() => signedRoutes.url([NewsletterController, 'open'], { list: 'w' }, { ttlMs: -1 })),
      'leyyo.protect.invalid-expiry',
    );
  });

  test('[server-t270] without the key ring nothing is signed, and a signed route answers 500', async () => {
    const memory = memoryServer([NewsletterController], 'notification-api');
    assert.equal(
      testTool.codeOf(() => signedRoutes.url([NewsletterController, 'open'], { list: 'w' })),
      'leyyo.http.signed-url.no-protection',
    );
    const reply = await follow(
      memory,
      `/notification-api/newsletters/weekly/unsubscribe?email=a&signature=x`,
    );
    assert.equal(reply.status, 500);
    // A route without @Signed is not touched.
    assert.equal((await follow(memory, '/notification-api/newsletters/weekly')).status, 200);
  });
});
