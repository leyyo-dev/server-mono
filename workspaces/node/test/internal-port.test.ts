import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import { testTool } from '@leyyo/core/testing';
import { lazyRecords, NoInput, Output, provider, type HandlerContext } from '@leyyo/core';
import { Get } from '@leyyo/common-http';
import { Controller, HTTP_REQUEST, httpServer } from '@leyyo/server';
import { NodeHttpProvider } from '@leyyo/server-node';

@Controller({ path: '/infra', isInternal: true })
class ProbeController {
  @Get('/live')
  @NoInput()
  @Output('leyyo.core.PlainText')
  live(): string {
    return 'UP';
  }
}

/** The signal of the last slow internal call. */
const slow: { signal?: AbortSignal | undefined } = {};

@Controller({ path: '/jobs', isInternal: true })
class SlowController {
  @Get('/slow')
  @NoInput()
  @Output('leyyo.core.PlainText')
  async slow(_input: undefined, ctx: HandlerContext): Promise<string> {
    slow.signal = ctx.get(HTTP_REQUEST).signal;
    await testTool.settle(500);
    return 'done';
  }
}

@Controller({ path: '/orders' })
class OrderController {
  @Get('/count')
  @NoInput()
  @Output('leyyo.core.PlainText')
  count(): string {
    return '3';
  }
}

afterEach(async () => {
  await httpServer.close({ timeoutMs: 100 });
  httpServer.$testReset();
  provider.$testClear('http-server');
});

/** The status of a GET on a local port. */
async function statusOf(port: number, path: string): Promise<number> {
  const response = await fetch(`http://127.0.0.1:${String(port)}${path}`);
  await response.arrayBuffer();
  return response.status;
}

describe('the internal port', () => {
  test('[server-t616] serves the internal routes only there; the main port answers 404 for them', async () => {
    const server = NodeHttpProvider.create()
      .http({ port: 0, internalPort: 0, host: '127.0.0.1', contextPath: 'shop' })
      .attach();
    httpServer.mount({ controllers: [ProbeController, OrderController] });
    const { port } = await server.listen();
    const internal = server.internalAddress;
    assert.ok(internal !== undefined && internal.port !== port);
    assert.equal(await statusOf(internal.port, '/shop/infra/live'), 200);
    assert.equal(await statusOf(port, '/shop/infra/live'), 404);
    assert.equal(await statusOf(port, '/shop/orders/count'), 200);
    assert.equal(await statusOf(internal.port, '/shop/orders/count'), 404);
    await server.close();
    assert.equal(server.internalAddress, undefined);
  });

  test('[server-t617] without an internal port one port serves every route, the internal ones too', async () => {
    const server = NodeHttpProvider.create().http({ port: 0, host: '127.0.0.1' }).attach();
    httpServer.mount({ controllers: [ProbeController, OrderController] });
    const { port } = await server.listen();
    assert.equal(server.internalAddress, undefined);
    assert.equal(await statusOf(port, '/infra/live'), 200);
    assert.equal(await statusOf(port, '/orders/count'), 200);
  });

  test('[server-t764] the close of the internal port, which waits for no call, leaves the signal of a running one alone', async () => {
    const server = NodeHttpProvider.create()
      .http({ port: 0, internalPort: 0, host: '127.0.0.1' })
      .attach();
    httpServer.mount({ controllers: [SlowController] });
    await server.listen();
    const asked = statusOf(server.internalAddress?.port ?? 0, '/jobs/slow').catch(() => 'cut');
    assert.equal(await testTool.until(() => slow.signal !== undefined), true);
    await server.close();
    assert.equal(await asked, 'cut');
    await testTool.settle(20);
    assert.equal(slow.signal?.aborted, false);
  });

  test('[server-t739] a route run inside the process (a bulk call) never reaches an internal route the main port hides', async () => {
    const server = NodeHttpProvider.create()
      .http({ port: 0, internalPort: 0, host: '127.0.0.1' })
      .attach();
    httpServer.mount({ controllers: [ProbeController, OrderController] });
    await server.listen();
    const call = async (path: string): Promise<number> =>
      (
        await httpServer.dispatch({
          method: 'GET',
          path,
          query: {},
          headers: {},
          body: undefined,
          files: {},
        })
      ).status;
    assert.equal(await call('/infra/live'), 404);
    assert.equal(await call('/orders/count'), 200);
  });

  test('[server-t741] an internal controller of @Lazy() is served only on the internal port too', async () => {
    const data = {
      options: { path: '/ops', isInternal: true },
      routes: [{ member: 'secrets', method: 'GET', path: '/ops/secrets', version: 1 }],
    };
    lazyRecords.register({
      fqn: 'test.internal-port.OpsController',
      kind: 'controller',
      file: 'src/ops.controller.ts',
      data,
      hash: lazyRecords.hashOf('controller', data),
      load: () => Promise.reject(new Error('never loaded on the main port')),
    });
    const server = NodeHttpProvider.create()
      .http({ port: 0, internalPort: 0, host: '127.0.0.1' })
      .attach();
    httpServer.mount({ controllers: [OrderController] });
    const { port } = await server.listen();
    const internal = server.internalAddress;
    assert.ok(internal !== undefined);
    assert.equal(await statusOf(port, '/ops/secrets'), 404);
    // Reached: the load of its file is what fails.
    assert.equal(await statusOf(internal.port, '/ops/secrets'), 500);
  });
});
