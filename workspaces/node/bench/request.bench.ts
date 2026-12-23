import { existsSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, test } from 'vitest';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
/** The worker as one JavaScript file; below `node_modules`, so git and the tools skip it. */
const BUNDLE = join(ROOT, 'node_modules', '.cache', 'leyyo-bench', 'serve.mjs');
/** The server runs the built packages (`npm run build`), as a deployed application does. */
const isBuilt =
  existsSync(join(ROOT, 'dist', 'index.js')) &&
  existsSync(join(ROOT, '..', 'base', 'dist', 'index.js'));

const head = (method: string, path: string, body = ''): Buffer =>
  Buffer.from(
    `${method} ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nAccept: application/json\r\n` +
      (body === ''
        ? '\r\n'
        : `Content-Type: application/json\r\nContent-Length: ${String(Buffer.byteLength(body))}\r\n\r\n${body}`),
  );
const ONE = head('GET', '/r1/7');
const LIST = head('GET', '/r1');
const CREATE = head(
  'POST',
  '/r1',
  JSON.stringify({ name: 'chain', brand: 'leyyo', stock: 1, priceCents: 1990, isActive: true }),
);

/** One kept-alive connection that asks one request at a time. */
class Client {
  private _socket: Socket | undefined;
  private _text = '';
  private _done: (() => void) | undefined;

  /** Opens the connection. */
  open(port: number): Promise<void> {
    return new Promise((resolve) => {
      const socket = connect(port, '127.0.0.1', resolve);
      socket.setNoDelay(true);
      socket.on('data', (chunk: Buffer) => {
        this._read(chunk);
      });
      this._socket = socket;
    });
  }

  /** Writes a request and waits for its whole answer. */
  ask(request: Buffer): Promise<void> {
    return new Promise((resolve) => {
      this._done = resolve;
      this._socket?.write(request);
    });
  }

  /** Closes the connection. */
  close(): void {
    this._socket?.destroy();
  }

  private _read(chunk: Buffer): void {
    this._text += chunk.toString('latin1');
    const end = this._text.indexOf('\r\n\r\n');
    if (end < 0) {
      return;
    }
    const length = Number(/content-length: (\d+)/i.exec(this._text.slice(0, end))?.[1] ?? 0);
    if (this._text.length >= end + 4 + length) {
      this._text = '';
      this._done?.();
    }
  }
}

describe.skipIf(!isBuilt)(
  'a later request through node:http (the built packages on a thread of their own, 10 routes, warm; one kept-alive connection on the loopback)',
  () => {
    let worker: Worker;
    const client = new Client();

    beforeAll(async () => {
      await build({
        entryPoints: [fileURLToPath(new URL('./fixtures/serve.ts', import.meta.url))],
        outfile: BUNDLE,
        bundle: true,
        packages: 'external',
        format: 'esm',
        platform: 'node',
        target: 'es2025',
        logLevel: 'error',
      });
      // Without the flags of this process (a loader, source maps): a plain start.
      worker = new Worker(BUNDLE, { execArgv: [] });
      const port = await new Promise<number>((resolve, reject) => {
        worker.once('message', resolve);
        worker.once('error', reject);
      });
      await client.open(port);
      // Past the first calls and the first tiers of the JIT: the bench measures a later request.
      for (let index = 0; index < 10_000; index++) {
        await client.ask(ONE);
        await client.ask(LIST);
        await client.ask(CREATE);
      }
    }, 120_000);

    afterAll(async () => {
      client.close();
      worker.postMessage('close');
      await new Promise((resolve) => worker.once('exit', resolve));
    });

    test('request', async ({ bench }) => {
      await bench.compare(
        bench('GET one (a path value in, a DTO of six fields out)', () => client.ask(ONE)),
        bench('GET list (no input, ten DTOs out)', () => client.ask(LIST)),
        bench('POST create (a body of five fields in, a DTO out)', () => client.ask(CREATE)),
      );
    });
  },
);
