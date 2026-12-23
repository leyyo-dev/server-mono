import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { Config, config, developerWarnings, Field, packageGuard } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { platformCheck } from '@leyyo/platform';

/** The section of `@leyyo/caller-ip` as far as the check reads it: its key of the proxies. */
@Config('test.platform.CallerIpConfig', { prefix: 'CALLER_IP' })
class CallerIpConfig {
  @Field('List<leyyo.core.PlainText>')
  trustedProxies: string[] = [];
}

/** The keys of the warnings `check` gave. */
const keysOf = (warn: { mock: { calls: readonly (readonly unknown[])[] } }): unknown[] =>
  warn.mock.calls.map(([key]) => key);

afterEach(() => {
  vi.restoreAllMocks();
  developerWarnings.$testReset();
  packageGuard.$testReset('@leyyo/caller-ip');
  config.$testReset();
});

describe('platformCheck', () => {
  test('[server-t622] detect finds the platforms whose variable is set and not empty', () => {
    const found = platformCheck.detect({ FLY_APP_NAME: 'orders', RENDER: '', PATH: '/bin' });
    assert.deepEqual(
      found.map((p) => p.id),
      ['fly'],
    );
    assert.deepEqual(platformCheck.detect({}), []);
    assert.equal(platformCheck.find('render')?.variable, 'RENDER');
    assert.equal(platformCheck.find('nowhere'), undefined);
  });

  test('[server-t623] a platform seen without its preset is a developer warning naming the preset', () => {
    const warn = vi.spyOn(developerWarnings, 'warn');
    const missing = platformCheck.check({ DYNO: 'web.1' });
    assert.deepEqual(
      missing.map((p) => p.id),
      ['heroku'],
    );
    assert.equal(warn.mock.calls.length, 1);
    const [key, message, params] = warn.mock.calls[0] ?? [];
    assert.equal(key, 'leyyo.platform.preset.missing');
    assert.match(message ?? '', /Heroku is seen \(DYNO\), but @leyyo\/platform\/heroku/);
    assert.ok(params !== undefined);
    assert.equal(params['preset'], '@leyyo/platform/heroku');
    assert.match(String(params['fix']), /CALLER_IP_TRUSTED_PROXIES/);
    assert.match(String(params['fix']), /the address of every caller stays the proxy's/);
  });

  test('[server-t624] no warning once the preset is imported, nor for a platform without a preset', async () => {
    assert.equal(platformCheck.isPresetApplied('railway'), false);
    await import('@leyyo/platform/railway');
    assert.equal(platformCheck.isPresetApplied('railway'), true);
    const warn = vi.spyOn(developerWarnings, 'warn');
    platformCheck.check({ RAILWAY_ENVIRONMENT_NAME: 'production', AWS_LAMBDA_FUNCTION_NAME: 'x' });
    assert.equal(keysOf(warn).includes('leyyo.platform.preset.missing'), false);
  });

  test('[server-t683] a preset without trusted proxies is a warning that names the key and whose address the caller has until it is set', async () => {
    await import('@leyyo/platform/railway');
    packageGuard.register('@leyyo/caller-ip');
    const warn = vi.spyOn(developerWarnings, 'warn');
    const warned = platformCheck.check({ RAILWAY_ENVIRONMENT_NAME: 'production' });
    assert.deepEqual(
      warned.map((p) => p.id),
      ['railway'],
    );
    assert.deepEqual(keysOf(warn), ['leyyo.platform.proxy.untrusted']);
    const [, message, params] = warn.mock.calls[0] ?? [];
    assert.match(
      message ?? '',
      /^Railway is seen \(RAILWAY_ENVIRONMENT_NAME\) and @leyyo\/platform\/railway is imported, but CALLER_IP_TRUSTED_PROXIES is not set: the address of every caller is the proxy's$/,
    );
    assert.ok(params !== undefined);
    assert.equal(params['key'], 'CALLER_IP_TRUSTED_PROXIES');
    assert.match(String(params['hint']), /CALLER_IP_CLIENT_HEADER=X-Real-IP/);
    assert.match(String(params['hint']), /publishes no address range of its proxy/);
    assert.match(String(params['fix']), /Set CALLER_IP_TRUSTED_PROXIES in the deployment/);
    // Only where the platform is seen: a developer machine with the preset imported stays quiet.
    warn.mockClear();
    assert.deepEqual(platformCheck.check({}), []);
    assert.equal(warn.mock.calls.length, 0);
  });

  test('[server-t684] no warning once the proxies are named: in the environment, or by any source of the loaded config', async () => {
    await import('@leyyo/platform/railway');
    packageGuard.register('@leyyo/caller-ip');
    const warn = vi.spyOn(developerWarnings, 'warn');
    const seen = { RAILWAY_ENVIRONMENT_NAME: 'production' };
    assert.deepEqual(
      platformCheck.check({ ...seen, CALLER_IP_TRUSTED_PROXIES: '10.0.12.0/24' }),
      [],
    );
    // An empty value names none.
    assert.equal(platformCheck.check({ ...seen, CALLER_IP_TRUSTED_PROXIES: '' }).length, 1);
    developerWarnings.$testReset();
    warn.mockClear();
    // A config file: the environment does not have the key, the loaded config does.
    config.load({
      sources: [testTool.source({ CALLER_IP_TRUSTED_PROXIES: '10.0.12.0/24' }, 'file')],
    });
    assert.deepEqual([...config.get(CallerIpConfig).trustedProxies], ['10.0.12.0/24']);
    assert.deepEqual(platformCheck.check(seen), []);
    assert.equal(warn.mock.calls.length, 0);
  });

  test('[server-t685] a preset whose header no package reads is a warning, until @leyyo/caller-ip is loaded', async () => {
    await import('@leyyo/platform/railway');
    const env = {
      RAILWAY_ENVIRONMENT_NAME: 'production',
      CALLER_IP_TRUSTED_PROXIES: '10.0.12.0/24',
    };
    const warn = vi.spyOn(developerWarnings, 'warn');
    assert.deepEqual(
      platformCheck.check(env).map((p) => p.id),
      ['railway'],
    );
    assert.deepEqual(keysOf(warn), ['leyyo.platform.preset.unread']);
    const [, message, params] = warn.mock.calls[0] ?? [];
    assert.match(
      message ?? '',
      /^@leyyo\/platform\/railway is imported, but @leyyo\/caller-ip is not loaded: nothing reads the header it names$/,
    );
    assert.ok(params !== undefined);
    assert.equal(params['reader'], '@leyyo/caller-ip');
    assert.match(String(params['fix']), /Install @leyyo\/caller-ip/);
    // Both findings of one platform: it is warned of once in the answer.
    warn.mockClear();
    developerWarnings.$testReset();
    assert.equal(platformCheck.check({ RAILWAY_ENVIRONMENT_NAME: 'production' }).length, 1);
    assert.deepEqual(keysOf(warn), [
      'leyyo.platform.proxy.untrusted',
      'leyyo.platform.preset.unread',
    ]);
    // Loaded: its guard registered the package.
    warn.mockClear();
    packageGuard.register('@leyyo/caller-ip');
    assert.deepEqual(platformCheck.check(env), []);
    assert.equal(warn.mock.calls.length, 0);
  });
});
