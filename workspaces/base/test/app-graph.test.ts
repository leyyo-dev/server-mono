import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import { appGraph, Fqn, Input, Output, provider, testResets } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { Get } from '@leyyo/common-http';
import { Controller, httpServer } from '@leyyo/server';
import { memoryServer, OrderIdDto } from './fixtures.ts';

afterEach(async () => {
  httpServer.$testReset();
  provider.$testClear('http-server');
  await testResets.$testRun();
});

@Fqn('test.graph.OrderController')
@Controller({ path: '/orders' })
class OrderController {
  @Get('/:orderId')
  @Input(OrderIdDto)
  @Output('number')
  one(input: OrderIdDto): number {
    return input.orderId;
  }
}

describe('the routes in the application graph (common-151)', () => {
  test('[server-t598] each mounted route is a node served by its controller', () => {
    memoryServer([OrderController]);
    const graph = appGraph.of();
    const serves = graph.edges.filter((e) => e.kind === 'serves');
    testMatch.same(
      serves.map((e) => [e.from, e.to, e.member]),
      [['route:GET /orders-api/orders/:orderId', 'provider:test.graph.OrderController', 'one']],
    );
    assert.ok(appGraph.toMermaid(graph).includes('(["GET /orders-api/orders/:orderId"])'));
  });
});
