import { strict as assert } from 'node:assert';
import { afterEach, describe, test, vi } from 'vitest';
import { developerWarnings, testResets } from '@leyyo/core';
import { nodeRuntime } from '@leyyo/server';

afterEach(async () => {
  vi.restoreAllMocks();
  await testResets.$testRun();
});

describe('the Node.js version of a function platform', () => {
  test('[server-t247] Node.js 24 and later pass without a warning', () => {
    const warned = vi.spyOn(developerWarnings, 'warn');
    assert.equal(nodeRuntime.check('aws-lambda', '24.0.0'), true);
    assert.equal(nodeRuntime.check('aws-lambda', 'v27.1.0'), true);
    assert.equal(nodeRuntime.check('aws-lambda'), true, 'the tests run on Node.js 24 or later');
    assert.equal(warned.mock.calls.length, 0);
  });

  test('[server-t248] an older one is warned of once, with the platform and what it offers', () => {
    const warned = vi.spyOn(developerWarnings, 'warn');
    assert.equal(nodeRuntime.check('google-functions', '22.11.0'), false);
    assert.equal(nodeRuntime.check('google-functions', '22.11.0'), false);
    assert.equal(warned.mock.calls.length, 1);
    const [key, message, params] = warned.mock.calls[0] ?? [];
    assert.equal(key, 'leyyo.server.platform.node');
    assert.match(String(message), /google-functions runs the application on Node\.js 22\.11\.0/);
    assert.match(String(params?.['fix']), /--runtime nodejs24/);
    assert.equal(params?.['required'], '>=24');
  });

  test('[server-t249] a platform without advice of its own gets the general one', () => {
    const warned = vi.spyOn(developerWarnings, 'warn');
    nodeRuntime.check('some-functions', '20.0.0');
    assert.match(String(warned.mock.calls[0]?.[2]?.['fix']), /node:24/);
  });

  test('[server-t476] another runtime is not checked: its Node.js version is of a compatibility layer', () => {
    const warned = vi.spyOn(developerWarnings, 'warn');
    assert.equal(nodeRuntime.check('fetch', '22.19.0', 'Cloudflare-Workers'), true);
    assert.equal(nodeRuntime.check('fetch', '24.3.0', 'Bun/1.3.0'), true);
    assert.equal(nodeRuntime.check('fetch', '20.0.0', 'Deno/2.5.0'), true);
    assert.equal(warned.mock.calls.length, 0);
    assert.equal(nodeRuntime.check('fetch', '22.19.0', 'Node.js/22'), false);
    assert.equal(warned.mock.calls.length, 1);
  });
});
