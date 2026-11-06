import { describe, expect, it, vi } from 'vitest';
import { packageGuard, type DeveloperError } from '@leyyo/core';
import '@leyyo/server-express';

describe('[2.1] one copy per process', () => {
  it('[2.1.1] the key is set on globalThis under the shared symbol', () => {
    expect(
      (globalThis as Record<symbol, unknown>)[Symbol.for('@leyyo/server-express/registry')],
    ).toBe(true);
    expect(packageGuard.has('@leyyo/server-express')).toBe(true);
  });

  it('[2.1.2] importing the package again throws a duplicate-package error with its name', async () => {
    vi.resetModules();
    packageGuard.$testReset('@leyyo/core');
    packageGuard.$testReset('@leyyo/server');
    const error = await import('@leyyo/server-express').then(
      () => undefined,
      (e: unknown) => e,
    );
    expect((error as DeveloperError).code).toBe('leyyo.core.package.duplicate');
    expect((error as DeveloperError).params['packageName']).toBe('@leyyo/server-express');
  });
});
