import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import { NoInput, Output, provider } from '@leyyo/core';
import { Get } from '@leyyo/common-http';
import { Controller, httpServer } from '@leyyo/server';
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
});
