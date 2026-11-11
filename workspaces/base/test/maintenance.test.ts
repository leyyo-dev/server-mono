import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import { Field, Fqn, Input, provider, systemInfo, type ErrorResponse } from '@leyyo/core';
import { Get, Path } from '@leyyo/common-http';
import {
  Controller,
  httpMaintenance,
  httpServer,
  MemoryHttpProvider,
  type HttpMaintenanceCommand,
} from '@leyyo/server';

class OrderIdDto {
  @Path() @Field('integer') orderId!: number;
}

@Fqn('test.maintenance.OrderController')
@Controller({ path: '/orders' })
class OrderController {
  @Get('/:orderId')
  @Input(OrderIdDto)
  one(input: OrderIdDto): number {
    return input.orderId;
  }

  @Get()
  list(): number[] {
    return [1];
  }
}

@Fqn('leyyo.server.test.ProbeController')
@Controller({ path: '/probes' })
class ProbeController {
  @Get('/live')
  live(): string {
    return 'UP';
  }
}

function server(): MemoryHttpProvider {
  const memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
  httpServer.mount({ controllers: [OrderController, ProbeController] });
  return memory;
}

const off = (command: HttpMaintenanceCommand): void => {
  httpMaintenance.$testApply('on', command);
};

afterEach(() => {
  httpMaintenance.$testReset();
  httpServer.$testReset();
  provider.$testClear('http-server');
});

describe('[4.1] maintenance', () => {
  test('[4.1.1] a route that is off answers 503 with the reason, the end and Retry-After', async () => {
    const memory = server();
    const until = new Date(Date.now() + 60_000).toISOString();
    off({ method: 'GET', path: '/orders-api/orders/:orderId', reason: 'migration', until });
    const reply = await memory.inject({ method: 'GET', path: '/orders-api/orders/7' });
    assert.equal(reply.status, 503);
    const body = reply.body as ErrorResponse;
    assert.equal(body.name, 'leyyo.http.RouteMaintenanceError');
    assert.equal(reply.statusText, 'leyyo.http.RouteMaintenanceError');
    assert.equal(body.message, 'The route is off for maintenance');
    assert.deepEqual(body.params, { $status: 503, reason: 'migration', until });
    const retry = Number(reply.headers['Retry-After']);
    assert.ok(retry > 55 && retry <= 60, String(retry));
    assert.equal((await memory.inject({ method: 'GET', path: '/orders-api/orders' })).status, 200);
  });

  test('[4.1.2] a controller is off as a whole; Leyyo routes never are', async () => {
    const memory = server();
    off({ controller: 'test.maintenance.OrderController' });
    assert.equal((await memory.inject({ method: 'GET', path: '/orders-api/orders' })).status, 503);
    off({});
    const probe = await memory.inject({ method: 'GET', path: '/orders-api/probes/live' });
    assert.equal(probe.status, 200);
  });

  test('[4.1.3] off lifts what it covers; a passed end lifts it by itself', async () => {
    const memory = server();
    off({ method: 'GET', path: '/orders-api/orders' });
    off({ path: '/orders-api/orders/:orderId', until: new Date(Date.now() - 1000).toISOString() });
    assert.equal(
      (await memory.inject({ method: 'GET', path: '/orders-api/orders/7' })).status,
      200,
    );
    httpMaintenance.$testApply('off', { path: '/orders-api/orders' });
    assert.equal(httpMaintenance.commands.length, 1);
    assert.equal((await memory.inject({ method: 'GET', path: '/orders-api/orders' })).status, 200);
  });

  test('[4.1.4] a command for another service or pod, or with a wrong shape, is skipped', () => {
    off({ service: `${systemInfo.serviceName ?? 'x'}-other` });
    off({ pod: `${systemInfo.hostname}-other` });
    httpMaintenance.$testApply('on', { until: 'not a time' });
    httpMaintenance.$testApply('on', { path: 7 } as unknown as HttpMaintenanceCommand);
    assert.equal(httpMaintenance.commands.length, 0);
  });
});
