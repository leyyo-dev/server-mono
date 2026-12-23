import { beforeAll, describe, test } from 'vitest';
import { httpServer, MemoryHttpProvider, type InjectedRequest } from '@leyyo/server';
import { defineResources } from './fixtures/shop.ts';

const ONE: InjectedRequest = {
  method: 'GET',
  path: '/r1/7',
  headers: { accept: 'application/json' },
};
const LIST: InjectedRequest = {
  method: 'GET',
  path: '/r1',
  headers: { accept: 'application/json' },
};
const CREATE: InjectedRequest = {
  method: 'POST',
  path: '/r1',
  headers: { 'content-type': 'application/json' },
  body: { name: 'chain', brand: 'leyyo', stock: 1, priceCents: 1990, isActive: true },
};

describe('a later request through the memory server (10 routes, warm; no network, no JSON text)', () => {
  let memory: MemoryHttpProvider;

  beforeAll(async () => {
    memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: defineResources(2) });
    // Past the first calls and the first tiers of the JIT: the bench measures a later request.
    for (let index = 0; index < 20_000; index++) {
      await memory.inject(ONE);
      await memory.inject(LIST);
      await memory.inject(CREATE);
    }
  });

  test('request', async ({ bench }) => {
    await bench.compare(
      bench('GET one (a path value in, a DTO of six fields out)', () => memory.inject(ONE)),
      bench('GET list (no input, ten DTOs out)', () => memory.inject(LIST)),
      bench('POST create (a body of five fields in, a DTO out)', () => memory.inject(CREATE)),
    );
  });
});
