import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import { Input, Output, provider } from '@leyyo/core';
import { Get } from '@leyyo/common-http';
import { Controller, httpServer, MemoryHttpProvider } from '@leyyo/server';
import { OrderIdDto } from './fixtures.ts';

@Controller({ path: '/orders' })
class OrderController {
  @Get('/:orderId')
  @Input(OrderIdDto)
  @Output('number')
  one(input: OrderIdDto): Promise<number> {
    return Promise.resolve(input.orderId);
  }
}

@Controller({ path: '/strict', isCaseInsensitive: false })
class StrictController {
  @Get('/:orderId')
  @Input(OrderIdDto)
  @Output('number')
  one(input: OrderIdDto): Promise<number> {
    return Promise.resolve(input.orderId);
  }
}

afterEach(() => {
  httpServer.$testReset();
  provider.$testClear('http-server');
});

describe('case-insensitive routes', () => {
  test('[server-t378] the server option makes every controller case-insensitive; a controller can keep its own case', async () => {
    const memory = MemoryHttpProvider.create().http({ isCaseInsensitive: true }).attach();
    httpServer.mount({ controllers: [OrderController, StrictController] });
    const loose = await memory.inject({ method: 'GET', path: '/ORDERS/7' });
    assert.equal(loose.status, 200);
    assert.equal(loose.body, 7);
    assert.equal((await memory.inject({ method: 'GET', path: '/strict/7' })).status, 200);
    assert.equal((await memory.inject({ method: 'GET', path: '/STRICT/7' })).status, 404);
  });
});
