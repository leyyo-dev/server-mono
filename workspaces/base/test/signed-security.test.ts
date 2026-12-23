import { strict as assert } from 'node:assert';
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, test } from 'vitest';
import {
  config,
  Container,
  defineCheck,
  Field,
  Fqn,
  Input,
  Lifecycle,
  logger,
  Output,
  pipeline,
  provider,
  Registry,
  registry,
  testResets,
  UnauthorizedError,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { Get, Query } from '@leyyo/common-http';
import { dataProtection, keyRing } from '@leyyo/protect';
import { veloPeople } from '@leyyo/test-velo';
import {
  Controller,
  httpServer,
  Signed,
  signedRoutes,
  type MemoryHttpProvider,
} from '@leyyo/server';
import { memoryServer } from './fixtures.ts';

// A file of its own: the handlers of another file would be noted as closed before these.
const EMAIL = veloPeople.find((p) => p.id === 'zofia-wojcik')?.email ?? 'zofia.wojcik@mail.example';

/**
 * A security rule that needs a security layer and refuses every caller, as `@Authenticate` of
 * `@leyyo/security` refuses a call without a credential: tagged `security` only.
 */
const signedInDef = defineCheck({
  fqn: 'velo.test.signed-security.SignedIn',
  contexts: ['http'],
  tags: ['security'],
  failure: UnauthorizedError,
  defaultCallback: () => false,
});
const SignedIn = signedInDef.factory(() => signedInDef.decorate(undefined));

/**
 * A decorator tagged `opens-security`, as `@Public` of `@leyyo/security` is. Not that package's
 * own: loaded, it checks every start for `@Authenticate`, and these tests start without a layer.
 */
const openDef = registry.define({
  fqn: 'velo.test.signed-security.Open',
  targets: ['class', 'method'],
  tags: ['security', 'opens-security'],
});
const Open = openDef.factory(() => openDef.decorate());

class EmailDto {
  @Query()
  @Field('leyyo.core.PlainText')
  email!: string;
}

/** Only signed links: the unsubscribe link of an email. */
@Fqn('velo.notification.DigestController')
@Controller({ path: '/digests' })
class DigestController {
  @Get('/unsubscribe')
  @Signed()
  @Input(EmailDto)
  @Output('string')
  unsubscribe(input: EmailDto): string {
    return `${input.email} left`;
  }
}

/** The same link in an application that authenticates every route: `@Public()` (`Open` here). */
@Fqn('velo.notification.ReminderController')
@Controller({ path: '/reminders' })
class ReminderController {
  @Get('/unsubscribe')
  @Open()
  @Signed()
  @Input(EmailDto)
  @Output('string')
  unsubscribe(input: EmailDto): string {
    return `${input.email} left`;
  }

  @Get('/snooze')
  @Signed()
  @Input(EmailDto)
  @Output('string')
  snooze(input: EmailDto): string {
    return `${input.email} snoozed`;
  }
}

/** Every route signed by the class: `@Public()` on the class or on a method, the same. */
@Fqn('velo.notification.SurveyController')
@Controller({ path: '/surveys' })
@Open()
@Signed()
class SurveyController {
  @Get('/answer')
  @Input(EmailDto)
  @Output('string')
  answer(input: EmailDto): string {
    return `${input.email} answered`;
  }

  // On the method it drops the caller rules of the class and the application, never the class's
  // `@Signed`: a rule that secures its route by itself stays, whatever level it was put on.
  @Get('/intro')
  @Open()
  @Output('string')
  intro(): string {
    return 'intro';
  }
}

type Controllers = Parameters<typeof memoryServer>[0];

/** A memory server with `controllers` under `notification-api`, the key ring loaded. */
async function ready(controllers: Controllers): Promise<MemoryHttpProvider> {
  dataProtection.attachMemory('main', { memory: { reason: 'the keys of a test' } });
  await keyRing.refresh();
  return memoryServer(controllers, 'notification-api');
}

/** How many `leyyo.core.security.none` a start of an application without a security layer logs. */
async function startAndCount(): Promise<number> {
  const lines = logger.$testCapture();
  const lifecycle = new Lifecycle({ container: new Container(), registry: new Registry() });
  await lifecycle.start();
  await lifecycle.stop();
  return lines.filter((l) => l.error?.code === 'leyyo.core.security.none').length;
}

beforeEach(() => {
  config.$testReset();
  config.load({
    sources: [testTool.source({ PROTECT_MASTER_KEYS: randomBytes(32).toString('base64') })],
  });
});

afterEach(async () => {
  await testResets.$testRun();
  httpServer.$testReset();
  provider.$testClear('http-server');
  logger.$testReset();
  config.$testReset();
});

describe('@Signed as the security of its route', () => {
  test('[server-t708] its definition says the route is secured, by itself and on a route only: the tags a security layer reads to ask for no @Authenticate', () => {
    // `security`: the route counts as secured for the HTTP server. `secures-itself`: no security
    // layer is missing (@leyyo/core) and no user is asked for at start (@leyyo/security).
    const tags = registry.get(Signed).tags;
    for (const tag of ['security', 'secures-itself', 'route-only']) {
      assert.ok(tags.includes(tag), tag);
    }
  });

  test('[server-t709] an application whose only closed routes are signed links gets no leyyo.core.security.none; a route that needs a security layer still brings it', async () => {
    const memory = await ready([DigestController]);
    const link = signedRoutes.url([DigestController, 'unsubscribe'], { email: EMAIL });
    assert.equal((await memory.inject({ method: 'GET', path: link })).status, 200);
    assert.equal(await startAndCount(), 0);
    // The control: a rule tagged `security` only is a route a missing security layer leaves open.
    // Declared here: declared with the others, the first start above would count it already.
    @Fqn('velo.notification.SubscriberController')
    @Controller({ path: '/subscribers' })
    class SubscriberController {
      @Get('/me')
      @SignedIn()
      @Output('string')
      me(): string {
        return 'me';
      }
    }
    httpServer.mount({ controllers: [SubscriberController] });
    assert.equal(
      (await memory.inject({ method: 'GET', path: '/notification-api/subscribers/me' })).status,
      401,
    );
    assert.equal(await startAndCount(), 1);
  });

  test('[server-t710] under a security rule of the whole application, @Public() drops that rule and never @Signed: the link is followed without a user, a forged one is refused', async () => {
    pipeline.use(signedInDef);
    const memory = await ready([ReminderController]);
    const link = signedRoutes.url([ReminderController, 'unsubscribe'], { email: EMAIL });
    testMatch.like(await memory.inject({ method: 'GET', path: link }), {
      status: 200,
      body: `${EMAIL} left`,
    });
    // `@Public()` opens nothing the signature closes.
    testMatch.like(await memory.inject({ method: 'GET', path: `${link}x` }), {
      status: 403,
      body: { name: 'leyyo.http.UrlSignatureInvalidError' },
    });
    testMatch.like(
      await memory.inject({
        method: 'GET',
        path: `/notification-api/reminders/unsubscribe?email=${encodeURIComponent(EMAIL)}`,
      }),
      { status: 403, body: { name: 'leyyo.http.UrlSignatureMissingError' } },
    );
    // `@Signed()` and `@Public()` on the class: the rule of the application goes, the class's stays.
    httpServer.mount({ controllers: [SurveyController] });
    const answer = signedRoutes.url([SurveyController, 'answer'], { email: EMAIL });
    assert.equal((await memory.inject({ method: 'GET', path: answer })).status, 200);
    assert.equal((await memory.inject({ method: 'GET', path: `${answer}x` })).status, 403);
    // `@Public()` on a method never drops the class's `@Signed` (`@leyyo/core` 2.0.277): the
    // route is not open, its link is still checked, and no user is asked for.
    testMatch.like(
      await memory.inject({ method: 'GET', path: '/notification-api/surveys/intro' }),
      { status: 403, body: { name: 'leyyo.http.UrlSignatureMissingError' } },
    );
    const intro = signedRoutes.url([SurveyController, 'intro'], {});
    testMatch.like(await memory.inject({ method: 'GET', path: intro }), {
      status: 200,
      body: 'intro',
    });
  });

  test('[server-t711] without @Public() the rule of the whole application stays: a signed link is asked for a user too (401), as every route of that application is', async () => {
    pipeline.use(signedInDef);
    const memory = await ready([ReminderController]);
    const link = signedRoutes.url([ReminderController, 'snooze'], { email: EMAIL });
    testMatch.like(await memory.inject({ method: 'GET', path: link }), {
      status: 401,
      body: { name: 'leyyo.core.UnauthorizedError' },
    });
  });

  test("[server-t712] @Signed() on the controller and @Public() on a method, under a caller rule of the whole application and one of the class: the method's link is checked (missing, forged: 403) and followed without a user; its sibling without @Public() is asked for a user", async () => {
    /** The class signs every route and asks for a user; one route is opened. */
    @Fqn('velo.notification.CampaignController')
    @Controller({ path: '/campaigns' })
    @Signed()
    @SignedIn()
    class CampaignController {
      @Get('/preview')
      @Open()
      @Input(EmailDto)
      @Output('string')
      preview(input: EmailDto): string {
        return `${input.email} previewed`;
      }

      @Get('/send')
      @Input(EmailDto)
      @Output('string')
      send(input: EmailDto): string {
        return `${input.email} sent`;
      }
    }
    pipeline.use(signedInDef);
    const memory = await ready([CampaignController]);
    const preview = signedRoutes.url([CampaignController, 'preview'], { email: EMAIL });
    testMatch.like(
      await memory.inject({
        method: 'GET',
        path: `/notification-api/campaigns/preview?email=${encodeURIComponent(EMAIL)}`,
      }),
      { status: 403, body: { name: 'leyyo.http.UrlSignatureMissingError' } },
    );
    testMatch.like(await memory.inject({ method: 'GET', path: `${preview}x` }), {
      status: 403,
      body: { name: 'leyyo.http.UrlSignatureInvalidError' },
    });
    // Signed: neither the application's nor the class's caller rule is left to ask for a user.
    testMatch.like(await memory.inject({ method: 'GET', path: preview }), {
      status: 200,
      body: `${EMAIL} previewed`,
    });
    // The control: without `@Public()` a rightly signed link is asked for a user.
    const send = signedRoutes.url([CampaignController, 'send'], { email: EMAIL });
    testMatch.like(await memory.inject({ method: 'GET', path: send }), {
      status: 401,
      body: { name: 'leyyo.core.UnauthorizedError' },
    });
  });
});
