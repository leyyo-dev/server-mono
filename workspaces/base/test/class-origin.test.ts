import { describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { fileURLToPath } from 'node:url';
import { packageGuard, setFqn } from '@leyyo/core';
import { classOrigin } from '../src/server/class-origin.ts';

let count = 0;

/** Whose a class named `leyyo.*` that this stack frame defines is. */
function originOf(frame: string, name?: string): string {
  const spy = vi.spyOn(Error, 'captureStackTrace').mockImplementation((holder) => {
    // As Node.js loads a module: the frames after its own have no file.
    const stack = `Error\n    at ${frame}\n    at ModuleJob.run (node:internal/modules/job:1:2)`;
    Object.assign(holder, { stack });
  });
  onTestFinished(() => {
    spy.mockRestore();
  });
  class Probe {
    readonly id = count;
  }
  classOrigin.record(Probe, () => undefined);
  count++;
  setFqn(Probe, name ?? `leyyo.probe.OriginProbe${String(count)}`);
  return classOrigin.originOf(Probe);
}

describe('the origin of a class', () => {
  test('[server-t749] a path with parentheses is read whole', () => {
    for (const frame of [
      '/x/proj (1)/src/a.ts:3:1',
      'file:///x/(app)/a.ts:3:1',
      'load (/x/proj (1)/src/a.ts:3:1)',
      'async load (file:///x/(app)/a.ts:3:1)',
    ]) {
      assert.equal(originOf(frame), 'application', frame);
    }
  });

  test('[server-t750] the package.json above the file decides, never a guard; the name does for a bundle or an unknown file', () => {
    const core = fileURLToPath(import.meta.resolve('@leyyo/core'));
    assert.equal(originOf(`load (${core}:3:1)`), 'leyyo');
    assert.equal(originOf(new URL('../src/index.ts', import.meta.url).href + ':3:1'), 'leyyo');
    // A library of the application with a guard, as `leyyo generate` writes one.
    packageGuard.register('@acme/origin-shared', 'file:///srv/shared/dist/guard.js');
    // One bundle that holds the guard of a Leyyo package too.
    packageGuard.register('@leyyo/origin-bundled', 'file:///srv/app/dist/main.js');
    onTestFinished(() => {
      packageGuard.$testReset('@acme/origin-shared');
      packageGuard.$testReset('@leyyo/origin-bundled');
    });
    assert.equal(originOf('file:///srv/shared/dist/orders.js:3:1'), 'application');
    for (const frame of [
      'file:///srv/app/dist/main.js:900:1',
      `eval (webpack-internal:///./src/orders.ts:3:1)\n    at load (${core}:3:1)`,
      'load (<anonymous>)',
      'load (file://host/x/a.ts:3:1)',
    ]) {
      assert.equal(originOf(frame), 'unknown', frame);
    }
    class Plain {
      readonly id = 1;
    }
    setFqn(Plain, 'acme.probe.OriginPlain');
    assert.equal(classOrigin.originOf(Plain), 'application');
  });

  test('[server-t755] a controller Leyyo ships is never taken for one of the application, also in a bundle that cannot be told', () => {
    // One bundle: the guard of a workspace ran first, so the file does not look like a bundle.
    packageGuard.register('@acme/origin-first', 'file:///srv/one/dist/main.js');
    packageGuard.register('@leyyo/origin-second', 'file:///srv/one/dist/main.js');
    onTestFinished(() => {
      packageGuard.$testReset('@acme/origin-first');
      packageGuard.$testReset('@leyyo/origin-second');
    });
    const frame = 'file:///srv/one/dist/main.js:900:1';
    assert.equal(originOf(frame, 'leyyo.infra.InfraMetricsController'), 'unknown');
    assert.equal(originOf(frame), 'application');
  });
});
