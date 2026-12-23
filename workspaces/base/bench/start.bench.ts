import { describe, test } from 'vitest';
import { freshStart } from './fixtures/fresh-start.ts';

/** Every round is a new worker (a new isolate): few rounds, each a whole start. */
const ROUNDS = { time: 0, iterations: 12, warmupTime: 0, warmupIterations: 1 } as const;

/** A start with `routes` routes; the time is the worker's own, without loading the packages. */
async function startOf(routes: number): Promise<{ overriddenDuration: number }> {
  const times = await freshStart.run({ resources: routes / 5, laterRequests: 0 });
  return { overriddenDuration: times.firstAnswerMs };
}

describe.skipIf(!freshStart.isBuilt)(
  'start to first answer by the number of routes (the built packages in a fresh isolate, memory server; decorating, mounting, the first call)',
  () => {
    test('routes', async ({ bench }) => {
      await bench.compare(
        bench('10 routes', () => startOf(10)),
        bench('100 routes', () => startOf(100)),
        bench('500 routes', () => startOf(500)),
        ROUNDS,
      );
    });
  },
);
