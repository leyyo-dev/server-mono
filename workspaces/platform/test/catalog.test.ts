import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { platformCatalog } from '@leyyo/platform';
import pkg from '../package.json' with { type: 'json' };

describe('platformCatalog', () => {
  test('[server-t620] every entry is whole: a package when supported, a reason when not, a preset only for a container', () => {
    const ids = platformCatalog.map((p) => p.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const entry of platformCatalog) {
      assert.match(entry.id, /^[a-z0-9]+(-[a-z0-9]+)*$/, entry.id);
      assert.match(entry.docs, /^https:\/\//, entry.id);
      if (entry.support === 'supported') {
        assert.match(entry.packageName ?? '', /^@leyyo\/server(-[a-z]+)?$/, entry.id);
        assert.equal(entry.reason, undefined, entry.id);
      } else {
        assert.equal(entry.packageName, undefined, entry.id);
        assert.equal(entry.preset, undefined, entry.id);
        assert.ok((entry.reason ?? '').length > 0, entry.id);
      }
      if (entry.preset !== undefined) {
        assert.equal(entry.kind, 'container', entry.id);
        assert.notEqual(entry.variable, undefined, entry.id);
        assert.equal(entry.preset.module, `@leyyo/platform/${entry.id}`);
        assert.ok(`./${entry.id}` in pkg.exports, entry.id);
        assert.match(entry.preset.source, /^https:\/\//, entry.id);
        // No preset names a trusted range: no platform of the catalog publishes one.
        assert.equal('CALLER_IP_TRUSTED_PROXIES' in entry.preset.values, false, entry.id);
      }
    }
  });

  test('[server-t621] every platform is a keyword of the package, and every preset an export', () => {
    for (const entry of platformCatalog) {
      assert.ok(pkg.keywords.includes(entry.id), entry.id);
    }
    const presets = Object.keys(pkg.exports).filter((key) => key !== '.');
    assert.deepEqual(
      presets.sort(),
      platformCatalog
        .filter((p) => p.preset !== undefined)
        .map((p) => `./${p.id}`)
        .sort(),
    );
  });

  test('[server-t689] the container platforms with a preset name their deployment files, each file once', () => {
    const files = Object.fromEntries(
      platformCatalog.filter((p) => p.deployFiles !== undefined).map((p) => [p.id, p.deployFiles]),
    );
    assert.deepEqual(files, {
      fly: ['fly.toml'],
      heroku: ['Procfile', 'heroku.yml'],
      railway: ['railway.json', 'railway.toml'],
      render: ['render.yaml'],
    });
    const all = Object.values(files).flat();
    assert.equal(new Set(all).size, all.length);
    for (const entry of platformCatalog) {
      if (entry.preset !== undefined) {
        assert.ok((entry.deployFiles ?? []).length > 0, entry.id);
      }
    }
  });
});
