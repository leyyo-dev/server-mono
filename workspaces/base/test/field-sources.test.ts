// Apart from the server tests: a class with two sources on one field stays in the registry of
// the process, and the check of the registry at the start of a lifecycle would find it there.
import { strict as assert } from 'node:assert';
import { describe, test } from 'vitest';
import type { DeveloperError } from '@leyyo/core';
import { Field } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { Body, contract, Get, Query, routesOf } from '@leyyo/common-http';

/** The developer error `fn` throws. */
const thrown = (fn: () => unknown): DeveloperError => testTool.errorOf(fn) as DeveloperError;

describe('field sources', () => {
  test('[server-t147] a field has one source, paths are checked, a contract method never runs', () => {
    const twoSources = () => {
      class Both {
        @Query()
        @Body()
        @Field('leyyo.core.PlainText')
        x!: string;
      }
      return routesOf(Both);
    };
    assert.equal(thrown(twoSources).code, 'leyyo.core.decorator.conflict');
    assert.equal(thrown(() => Get('orders/x y')).code, 'leyyo.http.invalid-path');
    assert.equal(thrown(() => contract()).code, 'leyyo.http.not-implemented');
  });
});
