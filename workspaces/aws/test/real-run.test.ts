// The provider on Lambda's own Node.js runtime (server-462): the function of `test/lambda` is
// bundled into `.lambda/` and called through the runtime interface emulator (`ly-lambda` of
// leyyo/docker-compose, started with `LY_LAMBDA_TASK` pointing at that folder). Runs only when
// `SERVER_AWS_LAMBDA_URL` is set; restart the container after the function changed, since the
// runtime keeps a loaded handler.
import { beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { fileURLToPath } from 'node:url';
import { testTool } from '@leyyo/core/testing';
import { build } from 'esbuild';
import { vitestKit } from '@leyyo/test/vitest';

const url = testTool.envOf('SERVER_AWS_LAMBDA')['url'];

/** Calls the function with an HTTP API (payload 2.0) event; the Lambda result. */
async function invoke(path: string, query = ''): Promise<Record<string, unknown>> {
  const event = {
    version: '2.0',
    rawPath: path,
    rawQueryString: query,
    headers: {},
    requestContext: { requestId: 'api-1', http: { method: 'GET', sourceIp: '10.0.0.1' } },
  };
  const response = await fetch(url ?? '', { method: 'POST', body: JSON.stringify(event) });
  return (await response.json()) as Record<string, unknown>;
}

describe.skipIf(url === undefined)('on the Lambda runtime', () => {
  vitestKit.useRealRun({
    package: '@leyyo/server-aws',
    target:
      'AWS Lambda Node.js 24 runtime (public.ecr.aws/lambda/nodejs:24, runtime interface emulator)',
    kind: 'emulator',
  });
  beforeAll(async () => {
    await build({
      entryPoints: [fileURLToPath(new URL('lambda/function.ts', import.meta.url))],
      outfile: fileURLToPath(new URL('../.lambda/index.mjs', import.meta.url)),
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node24',
      keepNames: true,
      conditions: ['@leyyo/server-mono'],
      // Bundled CommonJS dependencies call `require`, which an ES module lacks.
      banner: {
        js: "import { createRequire as __leyyoRequire } from 'node:module'; const require = __leyyoRequire(import.meta.url);",
      },
      logLevel: 'warning',
    });
  });

  test('[server-t471] a route answers through the runtime, under the context path', async () => {
    const result = await invoke('/orders-api/echo', 'word=hi');
    assert.equal(result['statusCode'], 200);
    assert.deepEqual(JSON.parse(String(result['body'])), { word: 'hi' });
    // Deferred work is waited for before the answer goes back.
    const deferred = await invoke('/orders-api/echo', 'word=defer-50');
    assert.equal(deferred['statusCode'], 200);
  });

  test('[server-t472] an error answers with its status and name through the runtime', async () => {
    const missing = await invoke('/orders-api/nope');
    assert.equal(missing['statusCode'], 404);
    assert.equal(
      (JSON.parse(String(missing['body'])) as { name: string }).name,
      'leyyo.http.RouteNotFoundError',
    );
    const invalid = await invoke('/orders-api/echo');
    assert.equal(invalid['statusCode'], 422);
  });
});
