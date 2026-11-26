import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { platformPeer } from '@leyyo/server';

describe('platformPeer', () => {
  test('[server-t389] takes the right-most X-Forwarded-For entry without its port, never one the client wrote', () => {
    const of = (value: string): string | undefined =>
      platformPeer.lastForwarded({ 'x-forwarded-for': value });
    assert.equal(of('6.6.6.6, 203.0.113.7'), '203.0.113.7');
    assert.equal(of('6.6.6.6,203.0.113.7:52311'), '203.0.113.7');
    assert.equal(of('[2001:db8::7]:443'), '2001:db8::7');
    assert.equal(of('6.6.6.6, 2001:db8::7'), '2001:db8::7');
    // The last entry is not an address: none, never the client's entry before it.
    assert.equal(of('6.6.6.6, unknown'), undefined);
    assert.equal(of('6.6.6.6, '), undefined);
    assert.equal(platformPeer.lastForwarded({}), undefined);
  });
});
