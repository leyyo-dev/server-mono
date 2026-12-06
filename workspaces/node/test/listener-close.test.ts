import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { testResets } from '@leyyo/core';
import { httpServer } from '@leyyo/server';
import { NodeHttpProvider } from '@leyyo/server-node';

test('[server-t504] a Node listener that binds after the close deadline is closed', async () => {
  const provider = NodeHttpProvider.create().http({ host: '127.0.0.1', port: 0 }).attach();
  httpServer.mount({ controllers: [] });
  const start = provider.listen.bind(provider);
  const allowBind = Promise.withResolvers<undefined>();
  let boundPort: number | undefined;
  const listen = vi.spyOn(provider, 'listen').mockImplementationOnce(async () => {
    await allowBind.promise;
    const address = await start();
    boundPort = address.port;
    return address;
  });
  const opening = httpServer.listen();

  try {
    await httpServer.close({ timeoutMs: 40 });
    assert.equal(provider.native.listening, false);

    allowBind.resolve(undefined);
    await opening;
    assert.ok(boundPort !== undefined && boundPort > 0);
    await vi.waitFor(() => {
      assert.equal(provider.native.listening, false);
    });
  } finally {
    allowBind.resolve(undefined);
    await opening;
    await httpServer.close();
    listen.mockRestore();
    await testResets.$testRun();
  }
});
