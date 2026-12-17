import { afterAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { Config, config, Field, testResets } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { platformCatalog, platformCheck } from '@leyyo/platform';

/** The keys of `CallerIpConfig` of `@leyyo/caller-ip` the presets give, read the same way. */
@Config('leyyo.platform.test.CallerIpStandIn', { prefix: 'CALLER_IP' })
class CallerIpStandIn {
  @Field('List<leyyo.core.PlainText>')
  forwardedHeaders: string[] = [];
  @Field('string')
  clientHeader = '';
}

afterAll(async () => {
  await testResets.$testRun();
});

const loads: Readonly<Record<string, () => Promise<unknown>>> = {
  fly: () => import('@leyyo/platform/fly'),
  heroku: () => import('@leyyo/platform/heroku'),
  railway: () => import('@leyyo/platform/railway'),
  render: () => import('@leyyo/platform/render'),
};

describe('preset modules', () => {
  test('[server-t625] each preset module gives the values of its catalog entry to config.preset, under the sources', async () => {
    const preset = vi.spyOn(config, 'preset');
    try {
      for (const entry of platformCatalog.filter((p) => p.preset !== undefined)) {
        const load = loads[entry.id];
        assert.notEqual(load, undefined, entry.id);
        preset.mockClear();
        await load?.();
        assert.deepEqual(preset.mock.calls, [[entry.preset?.values]], entry.id);
        assert.equal(platformCheck.isPresetApplied(entry.id), true, entry.id);
      }
    } finally {
      preset.mockRestore();
    }
  });

  test('[server-t626] the preset values are read like the environment, and a source wins over them', () => {
    // Fly's and Render's presets both name a client header; Render's was imported last.
    config.load({ sources: [testTool.source({})] });
    assert.equal(config.get(CallerIpStandIn).clientHeader, 'CF-Connecting-IP');
    assert.deepEqual([...config.get(CallerIpStandIn).forwardedHeaders], ['X-Forwarded-For']);
    config.load({ sources: [testTool.source({ CALLER_IP_CLIENT_HEADER: 'X-Own-Client' })] });
    assert.equal(config.get(CallerIpStandIn).clientHeader, 'X-Own-Client');
  });
});
