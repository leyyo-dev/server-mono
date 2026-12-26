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

describe('socketTimeoutMs', () => {
  test('[server-t773] closes a connection that stays silent past it, long before the headers limit', async () => {
    const server = NodeHttpProvider.create()
      .http({ port: 0, host: '127.0.0.1', socketTimeoutMs: 200 })
      .attach();
    httpServer.mount({ controllers: [] });
    const { port } = await server.listen();
    const socket = await open(port);
    // Half a request line, then nothing: the headers limit (60 s) is far away.
    socket.write('GET / HT');
    const startedAt = performance.now();
    await new Promise((resolve) => socket.once('close', resolve));
    const elapsedMs = performance.now() - startedAt;
    assert.ok(elapsedMs >= 150 && elapsedMs < 2_000, String(elapsedMs));
  });

  test('[server-t774] is a whole number from 0, refused otherwise', () => {
    assert.throws(
      () => NodeHttpProvider.create().http({ socketTimeoutMs: 1.5 }).attach(),
      (e: unknown) =>
        e instanceof Error && e.message.includes('socketTimeoutMs must be a whole number from 0'),
    );
  });
});

describe('connections still sending headers per address', () => {
  test('[server-t571] past maxPendingHeadersPerAddress are closed; one that sent its headers no longer counts', async () => {
    const lines: unknown[][] = [];
    const proto = Logger.prototype as unknown as { readonly warn: unknown };
    const logged = vi.spyOn(proto, 'warn', 'get').mockReturnValue((...args: unknown[]) => {
      lines.push(args);
    });
    onTestFinished(() => {
      logged.mockRestore();
    });
    const server = NodeHttpProvider.create()
      .http({ port: 0, host: '127.0.0.1', maxPendingHeadersPerAddress: 2 })
      .attach();
    httpServer.mount({ controllers: [] });
    const { port } = await server.listen();
    const closed = (socket: Socket): Promise<void> =>
      new Promise((resolve) => {
        socket.once('close', () => {
          resolve();
        });
      });
    // Two slow clients send half a request line and wait.
    const slow = [await open(port), await open(port)];
    for (const socket of slow) {
      socket.write('GET / HT');
    }
    const third = await open(port);
    await closed(third);
    assert.equal(
      slow.every((s) => !s.destroyed),
      true,
    );
    const refusals = (): unknown[][] =>
      lines.filter(
        (l) =>
          l[0] === 'connections still sending headers past maxPendingHeadersPerAddress were closed',
      );
    assert.equal(refusals().length, 1);
    // A slow client that finishes its headers frees its place.
    const answered = new Promise<string>((resolve) => {
      let text = '';
      slow[0]?.on('data', (chunk: Buffer) => {
        text += chunk.toString();
        if (text.includes('\r\n\r\n')) {
          resolve(text);
        }
      });
    });
    slow[0]?.write('TP/1.1\r\nHost: x\r\n\r\n');
    assert.match(await answered, /^HTTP\/1\.1 /);
    const fourth = await open(port);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(fourth.destroyed, false);
    // Half-sent requests would hold the close until its drain time.
    for (const socket of [...slow, fourth]) {
      socket.destroy();
    }
  });
});
