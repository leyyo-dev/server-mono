// Inputs typed by an interface or a type alias: their fields are known only from types.json
// (`leyyo extract`), so they have no decorators and no class (server-314).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  config,
  developerWarnings,
  Fqn,
  Input,
  Output,
  packageAssets,
  provider,
  typeRecords,
} from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { Get, Post } from '@leyyo/common-http';
import { Controller, httpServer } from '@leyyo/server';
import { memoryServer } from './fixtures.ts';

afterEach(() => {
  config.$testReset();
  httpServer.$testReset();
  provider.$testClear('http-server');
});

/** The order part of a line: a parent of `LineInput`, recorded on its own. */
interface OrderPart {
  orderId: number;
}

/** A line of an order, as a Velo handler takes it: an interface, not a DTO class. */
interface LineInput extends OrderPart {
  quantity: number;
}

/** A line without the `:orderId` its path has. */
interface QuantityOnly {
  quantity: number;
}

@Controller({ path: '/orders' })
@Fqn('velo.shop.LineController')
class LineController {
  @Post('/:orderId/lines')
  create(input: LineInput): LineInput {
    return input;
  }

  @Get('/:orderId/lines')
  list(input: LineInput): LineInput {
    return input;
  }

  @Post('/:orderId/notes')
  @Input('unknown')
  @Output('unknown')
  note(input: unknown): unknown {
    return { input };
  }

  @Post('/:orderId/chunks')
  @Input('unknown')
  @Output('unknown')
  chunk(input: unknown): unknown {
    return {
      isBytes: input instanceof Uint8Array,
      length: input instanceof Uint8Array ? input.length : Object.keys(input as object).length,
    };
  }

  @Post('/:orderId/quantity')
  quantity(input: QuantityOnly): QuantityOnly {
    return input;
  }
}

/** Writes the types.json `leyyo extract` would write for `LineController`, as the application's. */
function recordTypes(): void {
  const dir = mkdtempSync(join(tmpdir(), 'leyyo-interface-input-'));
  onTestFinished(() => {
    packageAssets.$testReset();
    typeRecords.$testReset();
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(join(dir, 'leyyo'));
  const integer = { type: 'leyyo.core.Integer' };
  writeFileSync(
    join(dir, 'leyyo', 'types.json'),
    JSON.stringify({
      version: 1,
      package: { name: 'app' },
      types: {
        'velo.shop.OrderPart': { fields: { orderId: integer } },
        'velo.shop.LineInput': {
          extends: ['velo.shop.OrderPart'],
          fields: { quantity: integer },
        },
        'velo.shop.QuantityOnly': { fields: { quantity: integer } },
      },
      handlers: {
        'velo.shop.LineController.create': {
          input: 'velo.shop.LineInput',
          output: 'velo.shop.LineInput',
        },
        'velo.shop.LineController.list': {
          input: 'velo.shop.LineInput',
          output: 'velo.shop.LineInput',
        },
        'velo.shop.LineController.quantity': {
          input: 'velo.shop.QuantityOnly',
          output: 'velo.shop.QuantityOnly',
        },
      },
    }),
  );
  packageAssets.useAppDir(dir);
  typeRecords.$testReset();
}

describe('inputs typed by an interface', () => {
  test('[server-t316] a recorded interface takes its path parameters by name and its other fields from the body or the query, inherited ones too', async () => {
    recordTypes();
    const memory = memoryServer([LineController]);
    testMatch.like(
      await memory.inject({
        method: 'POST',
        path: '/orders-api/orders/7/lines',
        body: { quantity: 2 },
      }),
      { status: 201, body: { orderId: 7, quantity: 2 } },
    );
    testMatch.like(
      await memory.inject({ method: 'GET', path: '/orders-api/orders/7/lines?quantity=3' }),
      { status: 200, body: { orderId: 7, quantity: 3 } },
    );
    // The path wins over a body that names the same field, as for a DTO's path field.
    testMatch.like(
      await memory.inject({
        method: 'POST',
        path: '/orders-api/orders/7/lines',
        body: { orderId: 8, quantity: 2 },
      }),
      { status: 201, body: { orderId: 7 } },
    );
  });

  test('[server-t468] a field of an interface never comes from a header or a cookie', async () => {
    recordTypes();
    const memory = memoryServer([LineController]);
    const sent = { quantity: '9', cookie: 'quantity=9; orderId=8' };
    testMatch.like(
      await memory.inject({
        method: 'POST',
        path: '/orders-api/orders/7/lines',
        headers: sent,
        body: { quantity: 2 },
      }),
      { status: 201, body: { orderId: 7, quantity: 2 } },
    );
    const listed = await memory.inject({
      method: 'GET',
      path: '/orders-api/orders/7/lines',
      headers: sent,
    });
    assert.notEqual((listed.body as { quantity?: unknown }).quantity, 9);
    assert.notEqual((listed.body as { quantity?: unknown }).quantity, '9');
  });

  test('[server-t528] a bytes body of an input without recorded fields stays bytes beside path parameters, never spread into an object', async () => {
    recordTypes();
    const memory = memoryServer([LineController]);
    testMatch.like(
      await memory.inject({
        method: 'POST',
        path: '/orders-api/orders/7/chunks',
        headers: { 'content-type': 'application/octet-stream' },
        body: new Uint8Array(1024 * 1024),
      }),
      { status: 201, body: { isBytes: true, length: 1024 * 1024 } },
    );
  });

  test('[server-t317] an input without recorded fields takes the body as it is with the path parameters; an interface without a field for a :param is warned of', async () => {
    recordTypes();
    const warned = vi.spyOn(developerWarnings, 'warn');
    onTestFinished(() => {
      warned.mockRestore();
    });
    const memory = memoryServer([LineController]);
    testMatch.like(
      await memory.inject({
        method: 'POST',
        path: '/orders-api/orders/7/notes',
        body: { text: 'ring twice' },
      }),
      { status: 201, body: { input: { text: 'ring twice', orderId: '7' } } },
    );
    const unread = warned.mock.calls.filter((c) => c[0] === 'leyyo.server.route.param.unread');
    assert.equal(unread.length, 1);
    assert.equal(
      unread[0]?.[1],
      'POST /orders-api/orders/:orderId/quantity of LineController.quantity has :orderId, but no field of velo.shop.QuantityOnly reads it',
    );
  });
});
