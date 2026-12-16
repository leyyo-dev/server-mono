// server-cloudflare on workerd, the runtime of Cloudflare Workers (server-7): the Worker is bundled
// as wrangler would (esbuild, `node:` modules left to the runtime, nodejs_compat) and answers
// through Miniflare, so no Cloudflare account is needed.
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

let folder = '';
let mf: Miniflare | undefined;
let printed = '';

/** Calls the Worker as Cloudflare's front end hands it a request. */
async function call(pathname: string, init?: RequestInit): Promise<Response> {
  if (mf === undefined) {
    assert.fail('workerd did not start');
  }
  // Miniflare's own Request and Response, from undici; the shapes are the web's.
  return (await mf.dispatchFetch(`http://worker.test/fn${pathname}`, init as never)) as never;
}

beforeAll(async () => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-workers-'));
  const bundle = path.join(folder, 'worker.mjs');
  await build({
    entryPoints: [path.join(import.meta.dirname, 'worker/worker.ts')],
    outfile: bundle,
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
  mf = new Miniflare({
    modules: true,
    scriptPath: bundle,
    modulesRoot: folder,
    compatibilityDate: '2026-08-01',
    compatibilityFlags: ['nodejs_compat', 'nodejs_compat_populate_process_env'],
    bindings: { DEPLOY_ENV: 'development' },
    handleRuntimeStdio(stdout: NodeJS.ReadableStream, stderr: NodeJS.ReadableStream) {
      stdout.on('data', (chunk: Buffer) => (printed += chunk.toString()));
      stderr.on('data', (chunk: Buffer) => (printed += chunk.toString()));
    },
  });
  await mf.ready;
}, 60_000);

afterAll(async () => {
  await mf?.dispose();
  fs.rmSync(folder, { recursive: true, force: true });
});

describe('server-cloudflare on workerd', () => {
  test("[server-t612] answers a query and a JSON body, streams an event stream, and takes the peer, the ray id and the Worker's text bindings", async () => {
    const echo = await call('/echo?word=hi');
    assert.equal(echo.status, 200);
    assert.deepEqual(await echo.json(), { word: 'hi' });

    const note = await call('/worker/note', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'hello' }),
    });
    assert.equal(note.status, 201);
    assert.deepEqual(await note.json(), { text: 'hello' });

    const info = await call('/worker/call', {
      headers: { 'cf-connecting-ip': '203.0.113.9', 'cf-ray': '8f1c2a3b4d5e6f70-IST' },
    });
    assert.equal(info.status, 200);
    assert.deepEqual(await info.json(), {
      peer: '203.0.113.9',
      invocationId: '8f1c2a3b4d5e6f70-IST',
      deployEnv: 'development',
    });
    assert.equal(info.headers.get('correlation-id'), '8f1c2a3b4d5e6f70-IST');

    const ticks = await call('/worker/ticks');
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
    assert.ok(!printed.includes('leyyo.server.platform.node'), 'workerd is not warned of');
  }, 60_000);
});
