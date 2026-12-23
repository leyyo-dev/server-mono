import { strict as assert } from 'node:assert';
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, test } from 'vitest';
import {
  AUTH_CLAIMS,
  AUTH_TOKEN,
  CALL_REQUEST,
  config,
  Field,
  Fqn,
  Input,
  logger,
  Output,
  pipeline,
  provider,
  registry,
  testResets,
  UnauthorizedError,
  type HandlerContext,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { Get, Query } from '@leyyo/common-http';
import { dataProtection, keyRing } from '@leyyo/protect';
import {
  Authenticate,
  Public,
  SecurityProvider,
  SecuritySetup,
  type SecurityOptions,
  type SecuritySetupOptions,
} from '@leyyo/security';
import { veloPeople } from '@leyyo/test-velo';
import { Controller, httpServer, Signed, signedRoutes } from '@leyyo/server';
import { memoryServer } from './fixtures.ts';

// The real `@Public` and `@Authenticate` of `@leyyo/security` (2.0.49 or later: an older one
// stopped every start with a `@Signed` route). A file of its own: loaded, that package checks
// every start, and the tests of `signed-security.test.ts` start without a security layer.
const EMAIL = veloPeople.find((p) => p.id === 'zofia-wojcik')?.email ?? 'zofia.wojcik@mail.example';

/** A security provider whose bearer `good` is the user `u-1`. */
class TestSecurityProvider extends SecurityProvider<undefined> {
  readonly native = undefined;

  static create(): SecuritySetup<TestSecurityProvider> {
    return new SecuritySetup(
      undefined,
      (o: Readonly<SecuritySetupOptions>) => new TestSecurityProvider(o.security),
    );
  }

  protected constructor(security: SecurityOptions | undefined) {
    super('test', undefined, security);
  }
}

class EmailDto {
  @Query()
  @Field('leyyo.core.PlainText')
  email!: string;
}

/** A route signed by itself, opened beside the rule. */
@Fqn('velo.notification.NewsletterController')
@Controller({ path: '/newsletters' })
class NewsletterController {
  @Get('/unsubscribe')
  @Public()
  @Signed()
  @Input(EmailDto)
  @Output('string')
  unsubscribe(input: EmailDto): string {
    return `${input.email} left`;
  }

  @Get('/archive')
  @Output('string')
  archive(): string {
    return 'archive';
  }
}

/** Every route signed by the class; one of them opened on the method. */
@Fqn('velo.notification.PollController')
@Controller({ path: '/polls' })
@Signed()
class PollController {
  @Get('/vote')
  @Public()
  @Input(EmailDto)
  @Output('string')
  vote(input: EmailDto): string {
    return `${input.email} voted`;
  }

  @Get('/result')
  @Input(EmailDto)
  @Output('string')
  result(input: EmailDto): string {
    return `${input.email} read`;
  }
}

beforeEach(() => {
  config.$testReset();
  config.load({
    sources: [testTool.source({ PROTECT_MASTER_KEYS: randomBytes(32).toString('base64') })],
  });
  TestSecurityProvider.create()
    .security({
      defaultSchemes: ['bearer'],
      schemes: {
        bearer: {
          extract: (ctx: HandlerContext) =>
            ctx.find(CALL_REQUEST)?.headers['authorization']?.replace(/^Bearer /, ''),
          verify: (credential: string, ctx: HandlerContext) => {
            if (credential !== 'good') {
              throw new UnauthorizedError();
            }
            ctx.set(AUTH_CLAIMS, { sub: 'u-1' });
            ctx.set(AUTH_TOKEN, credential);
          },
          challenge: () => 'Bearer',
        },
      },
    })
    .attach();
  // Every route of the application is authenticated.
  pipeline.use(registry.get(Authenticate));
});

afterEach(async () => {
  await testResets.$testRun();
  httpServer.$testReset();
  provider.$testClear('http-server');
  provider.$testClear('security');
  logger.$testReset();
  config.$testReset();
});

describe('@Signed with the @Public and the @Authenticate of @leyyo/security', () => {
  test('[server-t713] under an @Authenticate of the whole application, @Public() beside @Signed() and @Public() on a method of a signed controller both keep the signature check and ask for no user; a route without @Public() is asked for one', async () => {
    dataProtection.attachMemory('main', { memory: { reason: 'the keys of a test' } });
    await keyRing.refresh();
    const memory = memoryServer([NewsletterController, PollController], 'notification-api');
    const query = `?email=${encodeURIComponent(EMAIL)}`;
    // Beside the rule, on the method.
    const unsubscribe = signedRoutes.url([NewsletterController, 'unsubscribe'], { email: EMAIL });
    testMatch.like(await memory.inject({ method: 'GET', path: unsubscribe }), {
      status: 200,
      body: `${EMAIL} left`,
    });
    testMatch.like(
      await memory.inject({
        method: 'GET',
        path: `/notification-api/newsletters/unsubscribe${query}`,
      }),
      { status: 403, body: { name: 'leyyo.http.UrlSignatureMissingError' } },
    );
    // `@Signed()` on the controller, `@Public()` on the method: the signature is still checked.
    const vote = signedRoutes.url([PollController, 'vote'], { email: EMAIL });
    testMatch.like(await memory.inject({ method: 'GET', path: vote }), {
      status: 200,
      body: `${EMAIL} voted`,
    });
    testMatch.like(
      await memory.inject({ method: 'GET', path: `/notification-api/polls/vote${query}` }),
      { status: 403, body: { name: 'leyyo.http.UrlSignatureMissingError' } },
    );
    testMatch.like(await memory.inject({ method: 'GET', path: `${vote}x` }), {
      status: 403,
      body: { name: 'leyyo.http.UrlSignatureInvalidError' },
    });
    // The controls: without `@Public()` the application's `@Authenticate` asks for a user.
    const result = signedRoutes.url([PollController, 'result'], { email: EMAIL });
    assert.equal((await memory.inject({ method: 'GET', path: result })).status, 401);
    testMatch.like(
      await memory.inject({
        method: 'GET',
        path: result,
        headers: { authorization: 'Bearer good' },
      }),
      { status: 200, body: `${EMAIL} read` },
    );
    assert.equal(
      (await memory.inject({ method: 'GET', path: '/notification-api/newsletters/archive' }))
        .status,
      401,
    );
  });
});
