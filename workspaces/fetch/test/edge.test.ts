// server-fetch on runtimes that are not Node.js (server-73): the application is bundled as
// wrangler would (esbuild, `node:` modules left to the runtime) and answers on workerd, the
// runtime of Cloudflare Workers, through Miniflare; with SERVER_FETCH_RUNTIMES=bun,deno also on
// Bun (Bun.serve) and Deno (Deno.serve), in their Docker images (oven/bun:1, denoland/deno).
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import { execFileSync, spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

/** A runtime the bundle runs on: how it starts, how it is called, how it stops. */
interface Runtime {
  readonly name: string;
  start(bundle: string): Promise<void>;
  call(pathname: string, init?: RequestInit): Promise<Response>;
  stop(): Promise<void>;
  /** What the runtime printed. */
  logs(): string;
}

/** workerd through Miniflare, with nodejs_compat. */
function workerd(): Runtime {
  let mf: Miniflare | undefined;
  let printed = '';
  return {
    name: 'workerd',
    async start(bundle) {
      mf = new Miniflare({
        modules: true,
        scriptPath: bundle,
        modulesRoot: path.dirname(bundle),
        compatibilityDate: '2026-08-01',
        compatibilityFlags: ['nodejs_compat', 'nodejs_compat_populate_process_env'],
        bindings: { DEPLOY_ENV: 'development' },
        handleRuntimeStdio(stdout: NodeJS.ReadableStream, stderr: NodeJS.ReadableStream) {
          stdout.on('data', (chunk: Buffer) => (printed += chunk.toString()));
          stderr.on('data', (chunk: Buffer) => (printed += chunk.toString()));
        },
      });
      await mf.ready;
    },
    async call(pathname, init) {
      if (mf === undefined) {
        assert.fail('workerd did not start');
      }
      // Miniflare's own Request and Response, from undici; the shapes are the web's.
      return (await mf.dispatchFetch(`http://edge.test/fn${pathname}`, init as never)) as never;
    },
    async stop() {
      await mf?.dispose();
    },
    logs: () => printed,
  };
}

/** A free port of this machine. */
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => {
        resolve(port);
      });
    });
  });
}

/** Bun or Deno in its Docker image, serving the bundle's handler on a port. */
function container(name: 'bun' | 'deno'): Runtime {
  let port = 0;
  let id = '';
  return {
    name,
    async start(bundle) {
      const folder = path.dirname(bundle);
      const serve =
        name === 'bun'
          ? 'Bun.serve({ port: 3000, fetch: (request) => worker.fetch(request) });'
          : 'Deno.serve({ port: 3000 }, (request) => worker.fetch(request));';
      fs.writeFileSync(
        path.join(folder, 'serve.mjs'),
        `import worker from './worker.mjs';\n${serve}\n`,
      );
      port = await freePort();
      const image = name === 'bun' ? 'oven/bun:1' : 'denoland/deno:latest';
      const command = name === 'bun' ? ['bun', '/app/serve.mjs'] : ['run', '-A', '/app/serve.mjs'];
      id = execFileSync(
        'docker',
        [
          'run',
          '-d',
          '--rm',
          '-p',
          `127.0.0.1:${String(port)}:3000`,
          '-e',
          'DEPLOY_ENV=development',
          '-v',
          `${folder}:/app:ro`,
          image,
          ...command,
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      ).trim();
      await vi.waitFor(
        async () => {
          await fetch(`http://127.0.0.1:${String(port)}/fn/echo?word=up`);
        },
        { timeout: 30_000, interval: 200 },
      );
    },
    call: (pathname, init) => fetch(`http://127.0.0.1:${String(port)}/fn${pathname}`, init),
    stop() {
      if (id !== '') {
        execFileSync('docker', ['stop', '-t', '1', id], { stdio: 'ignore' });
      }
      return Promise.resolve();
    },
    logs: () => {
      if (id === '') {
        return '';
      }
      // Both streams, read here: the test run stays quiet.
      const read = spawnSync('docker', ['logs', id], { encoding: 'utf8' });
      return read.stdout + read.stderr;
    },
  };
}

const runtimes: Runtime[] = [
  workerd(),
  ...(process.env['SERVER_FETCH_RUNTIMES'] ?? '')
    .split(',')
    .map((r) => r.trim())
    .filter((r): r is 'bun' | 'deno' => r === 'bun' || r === 'deno')
    .map((r) => container(r)),
];

let folder = '';

beforeAll(async () => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-edge-'));
  await build({
    entryPoints: [path.join(import.meta.dirname, 'edge/worker.ts')],
    outfile: path.join(folder, 'worker.mjs'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'es2024',
    keepNames: true,
    conditions: ['workerd', '@leyyo/server-mono'],
    external: ['node:*'],
    logLevel: 'error',
    // A CommonJS dependency (busboy) requires `stream`: wrangler gives the bundle a require of
    // the runtime's modules under nodejs_compat, as this banner does.
    banner: {
      js: "import { createRequire as __leyyoRequire } from 'node:module'; const require = __leyyoRequire('file:///worker.mjs');",
    },
  });
}, 60_000);

afterAll(() => {
  fs.rmSync(folder, { recursive: true, force: true });
});

describe.each(runtimes)('server-fetch on $name', (runtime) => {
  beforeAll(async () => {
    await runtime.start(path.join(folder, 'worker.mjs'));
  }, 60_000);

  afterAll(async () => {
    await runtime.stop();
  });

  test('[server-t478] answers a query, a JSON body and a multipart upload, with ETags, and streams an event stream', async () => {
    const call = (pathname: string, init?: RequestInit): Promise<Response> =>
      runtime.call(pathname, init);
    const echo = await call('/echo?word=hi');
    assert.equal(echo.status, 200);
    assert.deepEqual(await echo.json(), { word: 'hi' });

    const note = await call('/edge/note', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hello' }),
    });
    assert.equal(note.status, 201);
    assert.deepEqual(await note.json(), { text: 'hello' });

    const boundary = 'leyyo-edge';
    const form = [
      `--${boundary}`,
      'Content-Disposition: form-data; name="file"; filename="a.txt"',
      'Content-Type: text/plain',
      '',
      'abc'.repeat(1000),
      `--${boundary}--`,
      '',
    ].join('\r\n');
    const file = await call('/edge/file', {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      body: form,
    });
    assert.equal(file.status, 201);
    assert.deepEqual(await file.json(), { name: 'a.txt', size: 3000, isWhole: true });

    const big = await call('/edge/big');
    const etag = big.headers.get('etag') ?? '';
    await big.arrayBuffer();
    assert.match(etag, /^W\/"/);
    const fresh = await call('/edge/big', { headers: { 'if-none-match': etag } });
    assert.equal(fresh.status, 304);

    const ticks = await call('/edge/ticks');
    assert.match(ticks.headers.get('content-type') ?? '', /^text\/event-stream/);
    const reader = (ticks.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes('tick-2')) {
      const step = await reader.read();
      assert.equal(step.done, false, 'the endless stream does not end by itself');
      text += decoder.decode(step.value, { stream: true });
    }
    await reader.cancel();

    assert.ok(
      !runtime.logs().includes('leyyo.server.platform.node'),
      'the runtime is not Node.js; not warned of',
    );
  }, 60_000);
});
