import { strict as assert } from 'node:assert';
import { AsyncLocalStorage } from 'node:async_hooks';
import { connect, type Socket } from 'node:net';
import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { Logger, NoInput, Output, provider } from '@leyyo/core';
import { EventStream, Get } from '@leyyo/common-http';
import { Controller, httpServer } from '@leyyo/server';
import { NodeHttpProvider } from '@leyyo/server-node';

/** A context of the code that starts the server, which its requests must not carry. */
const starter = new AsyncLocalStorage<string>();

/** Lets the slow route answer; set when the route is entered. */
let release: (() => void) | undefined;
let entered: Promise<void> = Promise.resolve();
let enter: () => void = () => undefined;

@Controller({ path: '/answers' })
class AnswerController {
  @Get('/slow')
  @NoInput()
  @Output('leyyo.core.PlainText')
  async slow(): Promise<string> {
    enter();
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return 'slow';
  }

  @Get('/feed')
  @EventStream()
  @Output('leyyo.core.PlainText')
  async *feed(): AsyncIterable<string> {
    yield 'first';
    enter();
    await new Promise<void>((resolve) => {
      release = resolve;
    });
  }

  @Get('/quick')
  @NoInput()
  @Output('leyyo.core.PlainText')
  quick(): string {
    return 'quick';
  }

  @Get('/starter')
  @NoInput()
  @Output('leyyo.core.PlainText')
  starter(): string {
    return starter.getStore() ?? 'none';
  }

  @Get('/large')
  @NoInput()
  @Output('leyyo.core.PlainText')
  large(): string {
    return 'x'.repeat(8 * 1024 * 1024);
  }
}

afterEach(async () => {
  release?.();
  release = undefined;
  await httpServer.close({ timeoutMs: 100 });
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

/** Resolves when the socket closes. */
function closed(socket: Socket): Promise<void> {
  return new Promise((resolve) => {
    if (socket.destroyed) {
      resolve();
      return;
    }
    socket.once('close', () => {
      resolve();
    });
  });
}

/** Collects what the socket receives. */
function received(socket: Socket): { readonly text: () => string } {
  let text = '';
  socket.on('data', (chunk: Buffer) => {
    text += chunk.toString('latin1');
  });
  return { text: () => text };
}

/** The warnings logged while the test runs. */
function warnings(): unknown[][] {
  const lines: unknown[][] = [];
  const proto = Logger.prototype as unknown as { readonly warn: unknown };
  const logged = vi.spyOn(proto, 'warn', 'get').mockReturnValue((...args: unknown[]) => {
    lines.push(args);
  });
  onTestFinished(() => {
    logged.mockRestore();
  });
  return lines;
}

describe('answers of a node:http server', () => {
  test('[server-t638] a request carries no async context of the code that started the server (a lifecycle hook)', async () => {
    const server = NodeHttpProvider.create().http({ port: 0, host: '127.0.0.1' }).attach();
    httpServer.mount({ controllers: [AnswerController] });
    const { port } = await starter.run('hook', () => server.listen());
    const answer = await fetch(`http://127.0.0.1:${String(port)}/answers/starter`);
    assert.equal(await answer.json(), 'none');
  });

  test('[server-t590] a drain sends an answer not yet started with Connection: close and closes its keep-alive connection once it is sent', async () => {
    entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const server = NodeHttpProvider.create().http({ port: 0, host: '127.0.0.1' }).attach();
    httpServer.mount({ controllers: [AnswerController] });
    const { port } = await server.listen();
    const socket = await open(port);
    const got = received(socket);
    socket.write('GET /answers/slow HTTP/1.1\r\nHost: x\r\nConnection: keep-alive\r\n\r\n');
    await entered;
    const started = Date.now();
    const closing = httpServer.close({ timeoutMs: 10_000 });
    release?.();
    await closed(socket);
    await closing;
    assert.ok(Date.now() - started < 5_000, 'the connection closed with its answer');
    assert.match(got.text(), /^HTTP\/1\.1 200 /);
    assert.match(got.text(), /\r\nconnection: close\r\n/i);
    assert.match(got.text(), /slow/);
  });

  test('[server-t593] a drain closes the keep-alive connection of an answer that started before it as soon as that answer ends', async () => {
    entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const server = NodeHttpProvider.create().http({ port: 0, host: '127.0.0.1' }).attach();
    httpServer.mount({ controllers: [AnswerController] });
    const { port } = await server.listen();
    const socket = await open(port);
    const got = received(socket);
    socket.write('GET /answers/feed HTTP/1.1\r\nHost: x\r\nConnection: keep-alive\r\n\r\n');
    await entered;
    await vi.waitFor(() => {
      assert.match(got.text(), /first/);
    });
    // Its head went before the drain: no `Connection: close`, so only the drain closes it.
    assert.doesNotMatch(got.text(), /\r\nconnection: close\r\n/i);
    const started = Date.now();
    const closing = httpServer.close({ timeoutMs: 10_000 });
    release?.();
    await closed(socket);
    await closing;
    assert.ok(Date.now() - started < 4_000, 'the connection closed when its answer ended');
  });

  test('[server-t591] an answer its client reads nothing of is cut after streamWriteStallMs, with one warning', async () => {
    const lines = warnings();
    const server = NodeHttpProvider.create()
      .http({ port: 0, host: '127.0.0.1', streamWriteStallMs: 200 })
      .attach();
    httpServer.mount({ controllers: [AnswerController] });
    const { port } = await server.listen();
    const socket = await open(port);
    socket.pause();
    socket.write('GET /answers/large HTTP/1.1\r\nHost: x\r\n\r\n');
    await vi.waitFor(
      () => {
        assert.equal(
          lines.filter((l) => l[0] === 'an answer was cut, its client read nothing').length,
          1,
        );
      },
      { timeout: 5_000 },
    );
    // A paused socket sees its end only once it reads what came before it.
    socket.resume();
    await closed(socket);
  });

  test('[server-t592] small answers read at once are never cut, also past streamWriteStallMs', async () => {
    const lines = warnings();
    const server = NodeHttpProvider.create()
      .http({ port: 0, host: '127.0.0.1', streamWriteStallMs: 50 })
      .attach();
    httpServer.mount({ controllers: [AnswerController] });
    const { port } = await server.listen();
    const socket = await open(port);
    const got = received(socket);
    for (let index = 0; index < 20; index++) {
      socket.write('GET /answers/quick HTTP/1.1\r\nHost: x\r\n\r\n');
    }
    await vi.waitFor(() => {
      assert.equal(got.text().split('HTTP/1.1 200 ').length - 1, 20);
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(socket.destroyed, false);
    assert.deepEqual(
      lines.filter((l) => l[0] === 'an answer was cut, its client read nothing'),
      [],
    );
  });
});
