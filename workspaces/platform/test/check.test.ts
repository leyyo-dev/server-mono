import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { developerWarnings } from '@leyyo/core';
import { platformCheck } from '@leyyo/platform';

afterEach(() => {
  vi.restoreAllMocks();
  developerWarnings.$testReset();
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
  });

  test('[server-t624] no warning once the preset is imported, nor for a platform without a preset', async () => {
    assert.equal(platformCheck.isPresetApplied('railway'), false);
    await import('@leyyo/platform/railway');
    assert.equal(platformCheck.isPresetApplied('railway'), true);
    const warn = vi.spyOn(developerWarnings, 'warn');
    assert.deepEqual(
      platformCheck.check({
        RAILWAY_ENVIRONMENT_NAME: 'production',
        AWS_LAMBDA_FUNCTION_NAME: 'x',
      }),
      [],
    );
    assert.equal(warn.mock.calls.length, 0);
  });
});
