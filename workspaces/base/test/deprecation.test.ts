import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import {
  ConflictError,
  config,
  defineCheck,
  defineNamespace,
  Deprecated,
  developerWarnings,
  ErrorDef,
  ForbiddenError,
  Fqn,
  Input,
  Output,
  pipeline,
  provider,
  testResets,
  UnauthorizedError,
  type HandlerContext,
} from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { Get } from '@leyyo/common-http';
import { Controller, HTTP_RESPONSE, httpServer } from '@leyyo/server';
import { memoryServer, OrderIdDto } from './fixtures.ts';

const FQN = defineNamespace('test.deprecation');

@ErrorDef(FQN, { message: 'Order {{orderId}} is locked' })
class OrderLockedError extends ConflictError {}

/** `Deprecation` of 2026-12-01 and `Sunset` of 2027-06-01, as `deprecations.toHeaders` sends them. */
const DEPRECATION = '@1796083200';
const SUNSET = 'Tue, 01 Jun 2027 00:00:00 GMT';

@Fqn('test.deprecation.OrderController')
@Controller({ path: '/orders' })
class OrderController {
  @Get('/:orderId')
  @Deprecated({
    since: '2.4',
    removeIn: '3.0',
    use: '/v2/orders',
    deprecatedAt: '2026-12-01',
    sunset: '2027-06-01',
  })
  @Input(OrderIdDto)
  @Output('number')
  one(input: OrderIdDto, ctx?: HandlerContext): number {
    if (input.orderId === 9) {
      throw new OrderLockedError({ orderId: input.orderId });
    }
    if (input.orderId === 7) {
      ctx?.find(HTTP_RESPONSE)?.setHeader('link', '</orders/7/items>; rel="items"');
    }
    return input.orderId;
  }

  /** Deprecated by versions only: the warning and the document mark it, no header goes. */
  @Get()
  @Deprecated({ since: '2.4', removeIn: '3.0', use: 'OrderController.one' })
  @Output('number[]')
  list(): number[] {
    return [1];
  }

  @Get('/stats/count')
  @Output('number')
  count(): number {
    return 1;
  }
}

/** A controller deprecated as a whole; a name in `use` is no address and sends no `Link`. */
@Fqn('test.deprecation.LegacyController')
@Deprecated({ since: '2.4', removeIn: '3.0', use: 'OrderController', deprecatedAt: '2026-12-01' })
@Controller({ path: '/legacy' })
class LegacyController {
  @Get()
  @Output('string')
  list(): string {
    return 'legacy';
  }
}

/** An auth layer that refuses every caller before the handler: 401. */
const signedInDef = defineCheck({
  fqn: 'test.deprecation.SignedIn',
  contexts: ['http'],
  tags: ['security'],
  failure: UnauthorizedError,
  defaultCallback: () => false,
});
const SignedIn = signedInDef.factory(() => signedInDef.decorate(undefined));

/** A permission layer that refuses every caller before the handler: 403. */
const adminDef = defineCheck({
  fqn: 'test.deprecation.Admin',
  contexts: ['http'],
  tags: ['security'],
  failure: ForbiddenError,
  defaultCallback: () => false,
});
const Admin = adminDef.factory(() => adminDef.decorate(undefined));

/** Handlers ever reached here: none, the middleware refuses first. */
const reached: string[] = [];

@Fqn('test.deprecation.GuardedController')
@Deprecated({ since: '2.4', removeIn: '3.0', use: '/v2/orders', deprecatedAt: '2026-12-01' })
@Controller({ path: '/guarded' })
class GuardedController {
  @Get('/signed-in')
  @SignedIn()
  @Output('string')
  signedIn(): string {
    reached.push('signed-in');
    return 'in';
  }

  @Get('/admin')
  @Admin()
  @Output('string')
  admin(): string {
    reached.push('admin');
    return 'admin';
  }
}

afterEach(async () => {
  pipeline.$testReset();
  reached.length = 0;
  httpServer.$testReset();
  provider.$testClear('http-server');
  config.$testReset();
  developerWarnings.$testReset();
  await testResets.$testRun();
});

describe('deprecated routes', () => {
  test('[server-t417] a deprecated handler or controller sends Deprecation, Sunset and Link with every answer, errors included; Link joins the handler`s own; versions alone send none', async () => {
    const memory = memoryServer([OrderController, LegacyController]);
    const ok = await memory.inject({ method: 'GET', path: '/orders-api/orders/5' });
    assert.equal(ok.status, 200);
    testMatch.like(ok.headers, {
      Deprecation: DEPRECATION,
      Sunset: SUNSET,
      Link: '</v2/orders>; rel="successor-version"',
    });
    const failed = await memory.inject({ method: 'GET', path: '/orders-api/orders/9' });
    assert.equal(failed.status, 409);
    testMatch.like(failed.headers, {
      Deprecation: DEPRECATION,
      Sunset: SUNSET,
      Link: '</v2/orders>; rel="successor-version"',
    });
    const invalid = await memory.inject({ method: 'GET', path: '/orders-api/orders/x' });
    assert.equal(invalid.status, 422);
    assert.equal(invalid.headers['Deprecation'], DEPRECATION);
    const linked = await memory.inject({ method: 'GET', path: '/orders-api/orders/7' });
    assert.equal(
      linked.headers['Link'],
      '</orders/7/items>; rel="items", </v2/orders>; rel="successor-version"',
    );
    assert.equal(Object.keys(linked.headers).filter((n) => n.toLowerCase() === 'link').length, 1);
    const versionsOnly = await memory.inject({ method: 'GET', path: '/orders-api/orders' });
    assert.equal(versionsOnly.status, 200);
    const count = await memory.inject({ method: 'GET', path: '/orders-api/orders/stats/count' });
    for (const reply of [versionsOnly, count]) {
      for (const name of ['Deprecation', 'Sunset', 'Link']) {
        assert.equal(reply.headers[name], undefined, name);
      }
    }
    const legacy = await memory.inject({ method: 'GET', path: '/orders-api/legacy' });
    assert.equal(legacy.headers['Deprecation'], DEPRECATION);
    assert.equal(legacy.headers['Sunset'], undefined);
    assert.equal(legacy.headers['Link'], undefined);
  });

  test('[server-t422] a 401 or 403 that middleware answers before the handler of a deprecated route carries Deprecation and Link too, also from app-wide middleware', async () => {
    const expect = (
      reply: { status: number; headers: Record<string, unknown> },
      status: number,
    ) => {
      assert.equal(reply.status, status);
      testMatch.like(reply.headers, {
        Deprecation: DEPRECATION,
        Link: '</v2/orders>; rel="successor-version"',
      });
    };
    const memory = memoryServer([GuardedController]);
    expect(await memory.inject({ method: 'GET', path: '/orders-api/guarded/signed-in' }), 401);
    expect(await memory.inject({ method: 'GET', path: '/orders-api/guarded/admin' }), 403);

    // The same through an auth layer of the whole application (`pipeline.use`).
    httpServer.$testReset();
    provider.$testClear('http-server');
    pipeline.use(signedInDef);
    const wide = memoryServer([OrderController]);
    const refused = await wide.inject({ method: 'GET', path: '/orders-api/orders/5' });
    assert.equal(refused.status, 401);
    testMatch.like(refused.headers, {
      Deprecation: DEPRECATION,
      Sunset: SUNSET,
      Link: '</v2/orders>; rel="successor-version"',
    });
    testMatch.same(reached, []);
  });
});
