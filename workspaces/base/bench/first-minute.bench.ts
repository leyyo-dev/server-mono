import { describe, test } from 'vitest';
import { freshStart, type FreshStartTimes } from './fixtures/fresh-start.ts';

/** Every round is a new worker (a new isolate): few rounds, each a whole first minute. */
const ROUNDS = { time: 0, iterations: 12, warmupTime: 0, warmupIterations: 1 } as const;
/** Ten requests a second for a minute, as the first-minute scenario of the comparisons asks. */
const LATER = 600;

/**
 * The fresh starts of this file, each of 20 routes with 600 requests after its first calls: round
 * `n` of every row reads the same start, so the six rows are six sides of the same runs.
 */
const starts: Promise<FreshStartTimes>[] = [];

/** A row: one time of each start, in the order of the rounds. */
function rowOf(key: keyof FreshStartTimes): () => Promise<{ overriddenDuration: number }> {
  let round = 0;
  return async () => {
    const times = await (starts[round++] ??= freshStart.run({
      resources: 4,
      laterRequests: LATER,
    }));
    return { overriddenDuration: times[key] };
  };
}

describe.skipIf(!freshStart.isBuilt)(
  'what the first requests of a process cost (the built packages in a fresh isolate, memory server, 20 routes, three of them asked in turn)',
  () => {
    test('first calls and the 600 requests after them', async ({ bench }) => {
      await bench.compare(
        bench('the first call of the process', rowOf('firstCallMs')),
        bench('the first call of a second route', rowOf('secondRouteMs')),
        bench('the first call of a third route', rowOf('thirdRouteMs')),
        bench('a later request, the median of 600', rowOf('laterMedianMs')),
        bench('a later request, the 99th percentile of 600', rowOf('laterP99Ms')),
        bench('the 600 later requests together', rowOf('laterSumMs')),
        ROUNDS,
      );
    });
  },
);
