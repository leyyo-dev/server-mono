import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { resolveType } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { PlatformKindItems, PlatformSupportItems } from '@leyyo/platform';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every exported literal value has an en text (the leyyo `txt` rule).
const texts = en as Record<string, Record<string, string> | undefined>;

describe('en texts', () => {
  test('[server-t619] every literal is registered under its FQN and has a text for each value', () => {
    for (const [fqn, items] of [
      ['leyyo.platform.PlatformKind', PlatformKindItems],
      ['leyyo.platform.PlatformSupport', PlatformSupportItems],
    ] as const) {
      assert.equal(resolveType(fqn).name, fqn);
      testMatch.same(Object.keys(texts[fqn] ?? {}).sort(), [...items].sort());
    }
  });
});
