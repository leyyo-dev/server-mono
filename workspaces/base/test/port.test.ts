import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import { config, ConfigLoadError, provider } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { MemoryHttpProvider } from '@leyyo/server';

afterEach(() => {
  config.$testReset();
  provider.$testClear('http-server');
});

/** The port of a memory server set up without one, after loading `env`. */
function portOf(env: Record<string, string> | undefined): number {
  if (env !== undefined) {
    config.load({ sources: [testTool.source(env, 'env')] });
  }
  const server = MemoryHttpProvider.create().attach();
  provider.$testClear('http-server');
  return server.port;
}

describe('the port of the server', () => {
  test('[server-t594] SERVER_PORT, else PORT, else 8040; the port of .http() wins over both', () => {
    assert.equal(portOf({ PORT: '9123' }), 9123);
    config.$testReset();
    assert.equal(portOf({ PORT: '9123', SERVER_PORT: '9124' }), 9124);
    config.$testReset();
    assert.equal(portOf({}), 8040);
    config.$testReset();
    assert.equal(portOf(undefined), 8040);
    config.load({ sources: [testTool.source({ PORT: '9123' }, 'env')] });
    assert.equal(MemoryHttpProvider.create().http({ port: 7001 }).attach().port, 7001);
  });

  test('[server-t595] a setup made before the config loads listens on the port of the config; a port out of range fails the load', () => {
    const early = MemoryHttpProvider.create().attach();
    assert.equal(early.port, 8040);
    config.load({ sources: [testTool.source({ PORT: '9125' }, 'env')] });
    assert.equal(early.port, 9125);
    config.$testReset();
    const error = testTool.errorOf(() =>
      config.load({ sources: [testTool.source({ PORT: '70000' }, 'env')] }),
    );
    assert.ok(error instanceof ConfigLoadError);
  });
});
