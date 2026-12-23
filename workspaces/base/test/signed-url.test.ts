import { strict as assert } from 'node:assert';
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, onTestFinished, test, vi } from 'vitest';
import {
  config,
  developerWarnings,
  Field,
  Fqn,
  Input,
  provider,
  testResets,
  type DeveloperError,
  type ErrorResponse,
  Output,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { Get, Path, Query } from '@leyyo/common-http';
import { dataProtection, keyRing } from '@leyyo/protect';
import { veloPeople } from '@leyyo/test-velo';
import {
  Controller,
  httpServer,
  Signed,
  signedLinks,
  signedRoutes,
  type MemoryHttpProvider,
} from '@leyyo/server';
import { memorySignedLinkStore } from '@leyyo/server/testing';
import { signedLinkStoreSuite } from '@leyyo/server-testing';
import { memoryServer } from './fixtures.ts';

const START = new Date('2026-11-18T10:00:00Z').getTime();
const zofia = veloPeople.find((p) => p.id === 'zofia-wojcik');
const EMAIL = zofia?.email ?? 'zofia.wojcik@mail.example';

/** The input of the unsubscribe link: the list in the path, the address in the query. */
class UnsubscribeDto {
  @Path()
  @Field('leyyo.core.PlainText')
  list!: string;
  @Query()
  @Field('leyyo.core.PlainText')
  email!: string;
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

/** How many times the confirmation ran. */
let confirmed = 0;

/** The input of the confirmation link. */
class ConfirmDto {
  @Query()
  @Field('leyyo.core.PlainText')
  email!: string;
}

@Fqn('velo.account.AccountController')
@Controller({ path: '/accounts' })
class AccountController {
  @Get('/confirm')
  @Signed({ once: true })
  @Input(ConfirmDto)
  @Output('string')
  confirm(input: ConfirmDto): string {
    confirmed++;
    return `${input.email} confirmed`;
  }
}

/** A memory server with the newsletter routes under `notification-api`, the key ring loaded. */
async function ready(): Promise<MemoryHttpProvider> {
  // The keys that sign the links stay in memory in every environment of these tests.
  dataProtection.attachMemory('main', { memory: { reason: 'the keys of a test' } });
  await keyRing.refresh();
  return memoryServer([NewsletterController, AccountController], 'notification-api');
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

signedLinkStoreSuite('memory', () => memorySignedLinkStore());

describe('links made for one use', () => {
  /** A link to the confirmation, made for one use, ending in an hour. */
  const confirmLink = (): string =>
    signedRoutes.url(
      [AccountController, 'confirm'],
      { email: EMAIL },
      { once: true, ttlMs: 3_600_000 },
    );

  test('[server-t355] a link made for one use works once; again it is refused with UrlSignatureUsedError', async () => {
    signedLinks.attachMemory();
    const memory = await ready();
    confirmed = 0;
    const link = confirmLink();
    assert.match(link, /[?&]once=[0-9a-f-]{36}\.\d+&/);
    const first = await follow(memory, link);
    assert.equal(first.status, 200);
    assert.equal(first.body, `${EMAIL} confirmed`);
    const again = await follow(memory, link);
    assert.equal(again.status, 403);
    assert.equal((again.body as ErrorResponse).name, 'leyyo.http.UrlSignatureUsedError');
    assert.equal(confirmed, 1);
    assert.equal((await follow(memory, confirmLink())).status, 200);
  });

  test('[server-t356] a route for one use takes no other signed link; a changed once is a wrong signature', async () => {
    signedLinks.attachMemory();
    const memory = await ready();
    const plain = signedRoutes.url([AccountController, 'confirm'], { email: EMAIL });
    assert.equal((await follow(memory, plain)).status, 403);
    const changed = confirmLink().replace(
      /once=([0-9a-f])/,
      (_, c: string) => `once=${c === '0' ? '1' : '0'}`,
    );
    assert.notEqual(changed, confirmLink());
    const reply = await follow(memory, changed);
    assert.equal(reply.status, 403);
    assert.equal((reply.body as ErrorResponse).name, 'leyyo.http.UrlSignatureInvalidError');
  });

  test('[server-t357] a link made for one use is marked on a plain signed route too', async () => {
    signedLinks.attachMemory();
    const memory = await ready();
    const link = signedRoutes.url(
      [NewsletterController, 'unsubscribe'],
      { list: 'weekly', email: EMAIL },
      { once: true, ttlMs: 3_600_000 },
    );
    assert.equal((await follow(memory, link)).status, 200);
    assert.equal((await follow(memory, link)).status, 403);
  });

  test('[server-t358] a route for one use without a store runs on a memory store made for it in test, with a developer warning', async () => {
    const warned = vi.spyOn(developerWarnings, 'warn');
    onTestFinished(() => {
      warned.mockRestore();
    });
    const memory = await ready();
    assert.ok(warned.mock.calls.some((c) => c[0] === 'leyyo.http.signed.link.memory'));
    assert.equal(signedLinks.get().name, 'memory');
    confirmed = 0;
    const link = confirmLink();
    assert.equal((await follow(memory, link)).status, 200);
    assert.equal((await follow(memory, link)).status, 403);
    assert.equal(confirmed, 1);
  });

  test('[server-t577] outside development and test a memory store needs a reason: without one the route for one use is closed', async () => {
    vi.stubEnv('DEPLOY_ENV', 'production');
    const warned = vi.spyOn(developerWarnings, 'warn');
    onTestFinished(() => {
      warned.mockRestore();
      vi.unstubAllEnvs();
    });
    const memory = await ready();
    assert.ok(warned.mock.calls.some((c) => c[0] === 'leyyo.server.route.signed.memory'));
    assert.equal(signedLinks.find(), undefined, 'a refused main is not kept');
    confirmed = 0;
    assert.equal((await follow(memory, confirmLink())).status, 500);
    assert.equal(confirmed, 0);
    assert.equal(signedLinks.refusalOfMain()?.code, 'leyyo.http.signed-link.memory-refused');
    signedLinks.attachMemory('main', { memory: { reason: 'one pod, a demo' } });
    assert.equal(signedLinks.refusalOfMain(), undefined);
    assert.equal(await signedLinks.consume('a', new Date(START + 60_000)), true);
  });

  test('[server-t701] the reason is the first text that is not blank, the option then the variable: a blank option never hides the variable', async () => {
    vi.stubEnv('DEPLOY_ENV', 'production');
    const warned = vi.spyOn(developerWarnings, 'warn');
    onTestFinished(() => {
      warned.mockRestore();
      vi.unstubAllEnvs();
    });
    const exceptions = (): Record<string, unknown>[] =>
      warned.mock.calls
        .filter((c) => c[0] === 'leyyo.http.signed.link.memory.exception')
        .map((c) => c[2] ?? {});
    config.$testReset();
    config.load({
      sources: [testTool.source({ SERVER_SIGNED_LINK_MEMORY_REASON: 'a preview deploy' })],
    });
    signedLinks.attachMemory('main', { memory: { reason: ' ' } });
    assert.equal(signedLinks.refusalOfMain(), undefined);
    assert.equal(await signedLinks.consume('a', new Date(START + 60_000)), true);
    const [byVariable, ...more] = exceptions();
    assert.equal(more.length, 0, 'logged once');
    assert.ok(byVariable !== undefined);
    assert.equal(byVariable['reason'], 'a preview deploy');
    assert.match(String(byVariable['hint']), /taken as given/);

    // The option comes first when it says something.
    signedLinks.attachMemory('audit', { memory: { reason: 'one pod' } });
    signedLinks.get('audit');
    assert.equal(exceptions()[1]?.['reason'], 'one pod');

    // Both blank: refused, and the fix leads with the one line that states a reason.
    signedLinks.$testReset();
    config.$testReset();
    config.load({ sources: [testTool.source({ SERVER_SIGNED_LINK_MEMORY_REASON: '  ' })] });
    signedLinks.attachMemory('main', { memory: { reason: '' } });
    const refusal = signedLinks.refusalOfMain();
    assert.ok(refusal !== undefined);
    assert.equal(refusal.code, 'leyyo.http.signed-link.memory-refused');
    const fix = String((refusal.params as { fix?: string }).fix);
    assert.equal(fix.split('\n')[1], "SERVER_SIGNED_LINK_MEMORY_REASON='one pod'");
  });

  test('[server-t702] in a process that never starts a server the first use of a memory store is checked: refused without a reason, logged once with one', async () => {
    vi.stubEnv('DEPLOY_ENV', 'production');
    const warned = vi.spyOn(developerWarnings, 'warn');
    onTestFinished(() => {
      warned.mockRestore();
      vi.unstubAllEnvs();
    });
    const end = new Date(START + 60_000);
    config.$testReset();
    signedLinks.attachMemory();
    // Before the config stage the variable cannot be read: nothing is decided yet.
    assert.equal(await signedLinks.consume('early', end), true);
    config.load({ sources: [testTool.source({})] });
    await assert.rejects(
      signedLinks.consume('a', end),
      testMatch.error({ code: 'leyyo.http.signed-link.memory-refused' }),
    );
    // Asked again by the next use, and by a store of another name too.
    const refused = testMatch.error({ code: 'leyyo.http.signed-link.memory-refused' });
    assert.throws(() => signedLinks.get(), refused);
    signedLinks.attachMemory('audit');
    assert.throws(() => signedLinks.get('audit'), refused);
    assert.equal(signedLinks.find('audit')?.name, 'memory', 'find checks none');

    signedLinks.$testReset();
    signedLinks.attachMemory('main', { memory: { reason: 'one pod' } });
    assert.equal(await signedLinks.consume('a', end), true);
    assert.equal(await signedLinks.consume('a', end), false);
    assert.equal(await signedLinks.consume('b', end), true);
    signedLinks.get();
    const logged = warned.mock.calls.filter(
      (c) => c[0] === 'leyyo.http.signed.link.memory.exception',
    );
    assert.equal(logged.length, 1, 'logged once over several uses');
    assert.equal(logged[0]?.[2]?.['reason'], 'one pod');
  });

  test('[server-t469] the marks of ended links are pruned on a use, at most once an hour', async () => {
    const store = memorySignedLinkStore();
    const prune = vi.spyOn(store, 'prune');
    signedLinks.attach('main', store);
    const end = new Date(START + 86_400_000);
    await signedLinks.consume('a', end);
    await signedLinks.consume('b', end);
    vi.setSystemTime(START + 3_599_000);
    await signedLinks.consume('c', end);
    assert.equal(prune.mock.calls.length, 1);
    vi.setSystemTime(START + 3_600_000);
    await signedLinks.consume('d', end);
    assert.equal(prune.mock.calls.length, 2);
    assert.equal(prune.mock.calls[1]?.[0].getTime(), START + 3_600_000);
  });

  test('[server-t359] a link for one use needs an end and a parameter cannot be named once; a taken, an invalid or an unknown store name is refused', async () => {
    signedLinks.attachMemory();
    await ready();
    const codeOf = (run: () => unknown): string | undefined =>
      (testTool.errorOf(run) as DeveloperError | undefined)?.code;
    assert.equal(
      codeOf(() =>
        signedRoutes.url([AccountController, 'confirm'], { email: EMAIL }, { once: true }),
      ),
      'leyyo.http.signed-url.once-without-end',
    );
    assert.equal(
      codeOf(() => signedRoutes.url([AccountController, 'confirm'], { email: EMAIL, once: 'x' })),
      'leyyo.http.signed-url.reserved-param',
    );
    assert.equal(
      codeOf(() => signedLinks.attach('main', memorySignedLinkStore())),
      'leyyo.http.signed-link.name-taken',
    );
    assert.equal(
      codeOf(() => signedLinks.attach('Main', memorySignedLinkStore())),
      'leyyo.http.signed-link.invalid-name',
    );
    assert.equal(
      codeOf(() => signedLinks.get('audit')),
      'leyyo.http.signed-link.unknown',
    );
  });
});
