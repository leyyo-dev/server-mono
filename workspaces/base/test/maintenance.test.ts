import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import { Output, config, Fqn, Input, provider, systemInfo, type ErrorResponse } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { Get } from '@leyyo/common-http';
import {
  Controller,
  httpMaintenance,
  MaintenanceConfig,
  httpServer,
  type HttpMaintenanceCommand,
  type MemoryHttpProvider,
} from '@leyyo/server';
import { OrderIdDto, memoryServer } from './fixtures.ts';

@Fqn('test.maintenance.OrderController')
@Controller({ path: '/orders' })
class OrderController {
  @Get('/:orderId')
  @Input(OrderIdDto)
  @Output('number')
  one(input: OrderIdDto): number {
    return input.orderId;
  }

  @Get()
  @Output('number[]')
  list(): number[] {
    return [1];
  }
}

@Fqn('leyyo.server.test.ProbeController')
@Controller({ path: '/probes' })
class ProbeController {
  @Get('/live')
  @Output('string')
  live(): string {
    return 'UP';
  }
}

const server = (): MemoryHttpProvider => memoryServer([OrderController, ProbeController]);

const off = (command: HttpMaintenanceCommand): void => {
  httpMaintenance.$testApply('on', command);
};

afterEach(() => {
  httpMaintenance.$testReset();
  httpServer.$testReset();
  provider.$testClear('http-server');
  config.$testReset();
});

describe('maintenance', () => {
  test('[server-t241] a route that is off answers 503 with the reason, the end and Retry-After', async () => {
    const memory = server();
    const until = new Date(Date.now() + 60_000).toISOString();
    off({ method: 'GET', path: '/orders-api/orders/:orderId', reason: 'migration', until });
    const reply = await memory.inject({ method: 'GET', path: '/orders-api/orders/7' });
    assert.equal(reply.status, 503);
    const body = reply.body as ErrorResponse;
    assert.equal(body.name, 'leyyo.http.RouteMaintenanceError');
    assert.equal(reply.statusText, 'leyyo.http.RouteMaintenanceError');
    assert.equal(body.message, 'The route is off for maintenance');
    assert.deepEqual(body.params, { reason: 'migration', until });
    assert.equal(body.status, 503);
    const retry = Number(reply.headers['Retry-After']);
    assert.ok(retry > 55 && retry <= 60, String(retry));
    assert.equal((await memory.inject({ method: 'GET', path: '/orders-api/orders' })).status, 200);
  });

  test('[server-t242] a controller is off as a whole; Leyyo routes never are', async () => {
    const memory = server();
    off({ controller: 'test.maintenance.OrderController' });
    assert.equal((await memory.inject({ method: 'GET', path: '/orders-api/orders' })).status, 503);
    off({});
    const probe = await memory.inject({ method: 'GET', path: '/orders-api/probes/live' });
    assert.equal(probe.status, 200);
  });

  test('[server-t243] off lifts what it covers; a passed end lifts it by itself', async () => {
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

  test('[server-t244] a command for another service or pod, or with a wrong shape, is skipped', () => {
    off({ service: `${systemInfo.serviceName ?? 'x'}-other` });
    off({ pod: `${systemInfo.instance}-other` });
    httpMaintenance.$testApply('on', { until: 'not a time' });
    httpMaintenance.$testApply('on', { path: 7 } as unknown as HttpMaintenanceCommand);
    assert.equal(httpMaintenance.commands.length, 0);
  });

  test('[server-t245] commands are bounded: passed ones are dropped, the oldest go past the cap, a big page is refused', () => {
    const past = new Date(Date.now() - 1_000).toISOString();
    off({ path: '/orders-api/orders', until: past });
    off({ path: '/orders-api/orders/:orderId' });
    // A command whose end passed is dropped when the next one comes.
    assert.equal(httpMaintenance.commands.length, 1);
    for (let index = 0; index < 1_005; index++) {
      off({ path: `/orders-api/x${String(index)}` });
    }
    assert.equal(httpMaintenance.commands.length, 1_000);
    assert.equal(httpMaintenance.commands[0]?.path, '/orders-api/x5');
    off({ path: '/orders-api/big', page: 'x'.repeat(64 * 1024 + 1) });
    assert.equal(
      httpMaintenance.commands.some((c) => c.path === '/orders-api/big'),
      false,
    );
  });

  test('[server-t246] SERVER_MAINTENANCE_CAN_SWITCH_FROM_HUB turns the hub commands on; the HTTP_ key is its older alias', () => {
    for (const key of [
      'SERVER_MAINTENANCE_CAN_SWITCH_FROM_HUB',
      'HTTP_MAINTENANCE_CAN_SWITCH_FROM_HUB',
    ]) {
      config.$testReset();
      config.load({ sources: [testTool.source({ [key]: 'true' })] });
      assert.equal(config.get(MaintenanceConfig).canSwitchFromHub, true);
    }
    config.$testReset();
    config.load({ sources: [testTool.source()] });
    assert.equal(config.get(MaintenanceConfig).canSwitchFromHub, false);
  });
});
