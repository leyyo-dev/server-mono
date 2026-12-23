// The worker of a fresh start: a new isolate, so nothing is compiled, cached or warm, as in a new
// process. It decorates the resources, mounts them on a memory server and answers; the times go
// back to the bench. Only `fresh-start.ts` starts this file.
import { parentPort, workerData } from 'node:worker_threads';
import { httpServer, MemoryHttpProvider, type InjectedRequest } from '@leyyo/server';
import { defineResources } from './shop.ts';
import type { FreshStartOptions, FreshStartTimes } from './fresh-start.ts';

// The default log writer of the core writes to stdout; a bench reads the times only.
process.stdout.write = (): boolean => true;

const options = workerData as FreshStartOptions;
const last = `r${String(options.resources - 1)}`;
const REQUESTS: readonly InjectedRequest[] = [
  { method: 'GET', path: `/${last}/7`, headers: { accept: 'application/json' } },
  { method: 'GET', path: '/r0', headers: { accept: 'application/json' } },
  {
    method: 'POST',
    path: `/${last}`,
    headers: { 'content-type': 'application/json' },
    body: { name: 'chain', brand: 'leyyo', stock: 1, priceCents: 1990, isActive: true },
  },
];

async function timed(request: InjectedRequest, memory: MemoryHttpProvider): Promise<number> {
  const started = performance.now();
  await memory.inject(request);
  return performance.now() - started;
}

const started = performance.now();
const controllers = defineResources(options.resources);
const decorated = performance.now();
const memory = MemoryHttpProvider.create().attach();
httpServer.mount({ controllers });
const mounted = performance.now();
const firstCalls: number[] = [];
for (const request of REQUESTS) {
  firstCalls.push(await timed(request, memory));
}
const firstAnswerMs = mounted - started + (firstCalls[0] ?? 0);
const later: number[] = [];
for (let index = 0; index < options.laterRequests; index++) {
  const request = REQUESTS[index % REQUESTS.length];
  if (request !== undefined) {
    later.push(await timed(request, memory));
  }
}
const sorted = later.toSorted((a, b) => a - b);
const times: FreshStartTimes = {
  decorateMs: decorated - started,
  mountMs: mounted - decorated,
  firstAnswerMs,
  firstCallMs: firstCalls[0] ?? 0,
  secondRouteMs: firstCalls[1] ?? 0,
  thirdRouteMs: firstCalls[2] ?? 0,
  laterMedianMs: sorted[sorted.length >> 1] ?? 0,
  laterP99Ms: sorted[Math.floor(sorted.length * 0.99)] ?? 0,
  laterSumMs: later.reduce((sum, value) => sum + value, 0),
};
parentPort?.postMessage(times);
