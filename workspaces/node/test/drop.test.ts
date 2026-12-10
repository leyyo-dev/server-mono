import { strict as assert } from 'node:assert';
import { connect, type Socket } from 'node:net';
import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { Logger, provider } from '@leyyo/core';
import { httpServer } from '@leyyo/server';
import { NodeHttpProvider } from '@leyyo/server-node';

afterEach(async () => {
  await httpServer.close();
  httpServer.$testReset();
  provider.$testClear('http-server');
});

/** Opens a connection and resolves once it is connected. */
function open(port: number): Promise<Socket> {
  return new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1', () => {
      resolve(socket);
    });
    socket.on('error', () => undefined);
    onTestFinished(() => {
      socket.destroy();
    });
  });
}

describe('connections past maxConnections', () => {
  test('[server-t558] are warned of once for a burst, with the limit and the count', async () => {
    const lines: unknown[][] = [];
    const proto = Logger.prototype as unknown as { readonly warn: unknown };
    const logged = vi.spyOn(proto, 'warn', 'get').mockReturnValue((...args: unknown[]) => {
      lines.push(args);
    });
    onTestFinished(() => {
      logged.mockRestore();
    });
    const server = NodeHttpProvider.create()
      .http({ port: 0, host: '127.0.0.1', maxConnections: 1 })
      .attach();
    httpServer.mount({ controllers: [] });
    const { port } = await server.listen();
    await open(port);
    await open(port);
    await open(port);
    const drops = (): unknown[][] =>
      lines.filter((l) => l[0] === 'connections past maxConnections were closed');
    await vi.waitFor(() => {
      assert.equal(drops().length, 1);
    });
    // The second drop falls within the minute: no line of its own.
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(drops().length, 1);
    assert.deepEqual(drops()[0]?.[1], { provider: server.label, maxConnections: 1, dropped: 1 });
  });
});
