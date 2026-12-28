import { afterEach, beforeEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  AUTH_CLAIMS,
  AUTH_TOKEN,
  CALL_REQUEST,
  catalog,
  config,
  isolated,
  lazyRecords,
  logger,
  provider,
  testResets,
  UnauthorizedError,
  type HandlerContext,
} from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import {
  SecurityProvider,
  SecuritySetup,
  type CallerGrants,
  type SecurityOptions,
  type SecuritySetupOptions,
} from '@leyyo/security';
import { httpServer } from '@leyyo/server';
import { memoryServer } from './fixtures.ts';

const FQN = 'server-test.SecuredReportController';
const URL_OF = new URL('./fixtures-isolated/secured-report.controller.ts', import.meta.url).href;
/** The record `leyyo extract` writes: the class authenticates and loads the grants of every route. */
const SECURITY = { authenticate: [], loadPermissions: true };
const DATA = {
  options: { path: '/secured' },
  routes: [
    { member: 'admin', method: 'GET', path: '/secured/admin/:id', version: 1, security: SECURITY },
    { member: 'one', method: 'GET', path: '/secured/:id', version: 1, security: SECURITY },
  ],
};

/** The security provider of the main thread: a bearer `good` is the user `u-1`, with grants. */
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

  override loadPermissions(): CallerGrants {
    return { permissions: ['reports-read', 'reports-audit'] };
  }
}

const attachSecurity = (): void => {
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
};

beforeEach(() => {
  // Workers of the tests load the TypeScript sources of the packages, as the test process does.
  isolated.$testUseExecArgv(['--conditions=@leyyo/server-mono', '--import', 'tsx']);
  lazyRecords.register({
    fqn: FQN,
    kind: 'controller',
    file: 'test/fixtures-isolated/secured-report.controller.ts',
    data: DATA,
    hash: lazyRecords.hashOf('controller', DATA),
    load: () => Promise.resolve(),
    url: URL_OF,
    isolated: true,
  });
  attachSecurity();
});

afterEach(async () => {
  vi.restoreAllMocks();
  config.$testReset();
  httpServer.$testReset();
  provider.$testClear('http-server');
  provider.$testClear('security');
  catalog.$testReset();
  logger.$testReset();
  await testResets.$testRun();
});

describe('the security of a controller of @Lazy() @Isolated()', { timeout: 60_000 }, () => {
  test('[server-t458] a protected isolated route without a credential is 401 and starts no worker', async () => {
    const memory = memoryServer([]);
    const run = vi.spyOn(isolated, 'run');
    const reply = await memory.inject({ method: 'GET', path: '/orders-api/secured/r-1' });
    testMatch.like(reply, {
      status: 401,
      headers: { 'WWW-Authenticate': 'Bearer' },
      body: { name: 'leyyo.core.UnauthorizedError' },
    });
    const refused = await memory.inject({
      method: 'GET',
      path: '/orders-api/secured/r-1',
      headers: { authorization: 'Bearer bad' },
    });
    testMatch.like(refused, { status: 401 });
    assert.equal(run.mock.calls.length, 0);
    assert.equal(isolated.running, 0);
  });

  test('[server-t459] with a valid credential the route runs in its worker, which sees the caller the main thread verified', async () => {
    const memory = memoryServer([]);
    const reply = await memory.inject({
      method: 'GET',
      path: '/orders-api/secured/r-1',
      headers: { authorization: 'Bearer good' },
    });
    testMatch.like(reply, {
      status: 200,
      body: { id: 'r-1', isWorker: true, subject: 'u-1', canAudit: true },
    });
  });

  test('[server-t460] the permission rules of the route run in the worker on the carried grants', async () => {
    const memory = memoryServer([]);
    const reply = await memory.inject({
      method: 'GET',
      path: '/orders-api/secured/admin/r-1',
      headers: { authorization: 'Bearer good' },
    });
    testMatch.like(reply, { status: 403, body: { name: 'leyyo.core.ForbiddenError' } });
  });

  test('[server-t461] the worker gets no credential: neither the token in its context nor the header of the request', async () => {
    const memory = memoryServer([]);
    const reply = await memory.inject({
      method: 'GET',
      path: '/orders-api/secured/r-2',
      headers: { authorization: 'Bearer good' },
    });
    testMatch.like(reply, { status: 200, body: { hasToken: false, hasAuthorization: false } });
  });
});
