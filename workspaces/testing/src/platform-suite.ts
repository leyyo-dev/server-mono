import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { developerWarnings, provider, testResets } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { httpServer, HttpServerHost, type HttpServerProvider } from '@leyyo/server';
import { defineEchoController } from '@leyyo/server/testing';
import { platformCheck } from '@leyyo/platform';

/** The warning of a preset without trusted proxies. */
const UNTRUSTED = 'leyyo.platform.proxy.untrusted';

/** The key every preset leaves to the deployment. */
const TRUSTED_PROXIES = 'CALLER_IP_TRUSTED_PROXIES';

/**
 * The start check of `@leyyo/platform` through a server package (server-34): the package imports
 * only `@leyyo/server`, which imports the catalog, so the start of an application on it warns
 * once of a container platform whose preset is imported while `CALLER_IP_TRUSTED_PROXIES` is not
 * set, also when the process starts a second server. `attach` attaches a server of the package (`port: 0`). `_file`, the number of the test
 * file, is kept for the callers.
 * `platformSuite(4, (http) => KoaProvider.create().http(http).attach())`.
 */
export function platformSuite(
  _file: number,
  attach: (http: { port: number; host: string }) => HttpServerProvider,
): void {
  /**
   * Forgets the server of a start, so the next one attaches its own; what the process logged
   * stays (`testResets` would forget the warnings too).
   */
  const forget = (): void => {
    httpServer.$testReset();
    provider.$testClear('http-server');
    provider.$testForgetPending();
  };

  /**
   * Starts and stops `count` applications in this process, one after another, each with a server
   * of the package (the area holds one server at a time), and gives the warnings of their starts.
   */
  const untrustedOf = async (count: number): Promise<readonly (readonly unknown[])[]> => {
    await import('@leyyo/platform/fly');
    assert.equal(platformCheck.isPresetApplied('fly'), true);
    vi.stubEnv('FLY_APP_NAME', 'orders');
    const warned: (readonly unknown[])[] = [];
    // The warnings are counted as logged (`emit` answers whether it wrote the line), so a repeat
    // that is not logged again does not count.
    const emit = developerWarnings.emit.bind(developerWarnings);
    vi.spyOn(developerWarnings, 'emit').mockImplementation((warning, target) => {
      const isLogged = emit(warning, target);
      if (isLogged && warning.key === UNTRUSTED) {
        warned.push([warning.key, warning.message, warning.params]);
      }
      return isLogged;
    });
    for (let index = 0; index < count; index += 1) {
      attach({ port: 0, host: '127.0.0.1' });
      const lifecycle = testTool.lifecycle([HttpServerHost, defineEchoController()]);
      await lifecycle.start();
      await lifecycle.stop();
      forget();
    }
    return warned;
  };

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    forget();
    await testResets.$testRun();
    developerWarnings.$testReset();
  });

  describe('the start check of the platform catalog', () => {
    test('[server-t686] the start warns once of a preset without trusted proxies, naming the key and whose address the caller has', async () => {
      const calls = await untrustedOf(1);
      assert.equal(calls.length, 1);
      const [, message, params] = calls[0] as [string, string, Record<string, unknown>];
      assert.match(message, /CALLER_IP_TRUSTED_PROXIES is not set/);
      assert.match(message, /the address of every caller is the proxy's/);
      assert.equal(params['key'], TRUSTED_PROXIES);
      assert.equal(params['preset'], '@leyyo/platform/fly');
    });

    test('[server-t687] no such warning once CALLER_IP_TRUSTED_PROXIES is set', async () => {
      vi.stubEnv(TRUSTED_PROXIES, '10.0.12.0/24');
      assert.equal((await untrustedOf(1)).length, 0);
    });

    test('[server-t688] two servers started in one process, one after another, warn once', async () => {
      assert.equal((await untrustedOf(2)).length, 1);
    });
  });
}
