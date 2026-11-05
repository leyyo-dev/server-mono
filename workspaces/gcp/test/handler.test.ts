import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Field, Input, lifecycle, Output } from '@leyyo/core';
import { Get, Query } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { GoogleFunctionsProvider } from '@leyyo/server-gcp';
import { getTestServer } from '@google-cloud/functions-framework/testing';

class EchoQuery {
  @Query() @Field('text') word!: string;
}

class EchoDto {
  @Field('text') word!: string;
}

@Controller({ path: '/echo' })
class EchoController {
  @Get()
  @Input(EchoQuery)
  @Output(EchoDto)
  echo(input: EchoQuery): EchoDto {
    return Object.assign(new EchoDto(), { word: input.word });
  }
}

// The entry module of a function: attach, then register under the deployment's target.
GoogleFunctionsProvider.create().http({ contextPath: 'fn' }).attach();
GoogleFunctionsProvider.register();

const server = getTestServer('leyyo-http');
let origin = '';

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve();
    });
  });
  origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterAll(async () => {
  server.close();
  await lifecycle.stop();
});

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

describe('[2.1] the Cloud Run function', () => {
  it('[2.1.1] starts the application on the first call only, then answers through the framework', async () => {
    const start = vi.spyOn(lifecycle, 'start');
    const [first, second] = await Promise.all([
      fetch(`${origin}/fn/echo?word=a`),
      fetch(`${origin}/fn/echo?word=b`),
    ]);
    expect(lifecycle.state).toBe('running');
    expect(start).toHaveBeenCalledTimes(1);
    expect(await first.json()).toEqual({ word: 'a' });
    expect(await second.json()).toEqual({ word: 'b' });
    expect(EchoController.name).toBe('EchoController');
  });

  it('[2.1.2] the trace id correlates a request without a correlation id', async () => {
    const w3c = await fetch(`${origin}/fn/echo?word=a`, {
      headers: { traceparent: `00-${TRACE}-00f067aa0ba902b7-01` },
    });
    expect(w3c.headers.get('correlation-id')).toBe(TRACE);
    const google = await fetch(`${origin}/fn/echo?word=a`, {
      headers: { 'x-cloud-trace-context': `${TRACE}/1;o=1` },
    });
    expect(google.headers.get('correlation-id')).toBe(TRACE);
    const given = await fetch(`${origin}/fn/echo?word=a`, {
      headers: { 'correlation-id': 'given-1', traceparent: `00-${TRACE}-00f067aa0ba902b7-01` },
    });
    expect(given.headers.get('correlation-id')).toBe('given-1');
  });
});
