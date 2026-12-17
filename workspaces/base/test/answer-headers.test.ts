import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import {
  callDeadline,
  config,
  Fqn,
  headerAliases,
  Input,
  Output,
  pipeline,
  provider,
  RawInput,
  testResets,
  type HandlerContext,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { Get, HttpList, Post, Put, viaHeader } from '@leyyo/common-http';
import {
  answerLinks,
  Controller,
  HTTP_REQUEST,
  HTTP_RESPONSE,
  httpPrefer,
  httpServer,
  listLinks,
  MemoryHttpProvider,
} from '@leyyo/server';
import { memoryServer, OrderIdDto } from './fixtures.ts';

@Fqn('test.answer-headers.OrderController')
@Controller({ path: '/orders' })
class OrderController {
  @Get()
  @Output(HttpList.type('number'))
  list(): HttpList<number> {
    return HttpList.of([3, 4], { limit: 2, offset: 2, total: 10 });
  }

  @Get('/seen')
  @RawInput()
  @Output('string')
  seen(_input: unknown, ctx?: HandlerContext): string {
    const headers = ctx?.find(HTTP_REQUEST)?.headers ?? {};
    const outgoing: Record<string, string> = {};
    callDeadline.toHeaders(outgoing);
    viaHeader.toHeaders(outgoing);
    return JSON.stringify({
      key: headers['idempotency-key'],
      tenant: headers['tenant-id'],
      hasAlias: 'x-idempotency-key' in headers,
      outgoing,
    });
  }

  @Get('/unchanged')
  @RawInput()
  @Output('string')
  unchanged(_input: unknown, ctx?: HandlerContext): string {
    ctx?.find(HTTP_RESPONSE)?.setStatus(304);
    ctx?.find(HTTP_RESPONSE)?.setHeader('ETag', 'W/"v1"');
    return 'the body of the cached answer';
  }

  @Get('/slow')
  @RawInput()
  @Output('string')
  async slow(_input: unknown, ctx?: HandlerContext): Promise<string> {
    const signal = ctx?.signal;
    await testTool.until(() => signal?.aborted);
    return (
      (signal?.reason as { constructor: { name: string } } | undefined)?.constructor.name ?? ''
    );
  }

  @Get('/tagged')
  @RawInput()
  @Output('number')
  tagged(_input: unknown, ctx?: HandlerContext): number {
    ctx?.find(HTTP_RESPONSE)?.setHeader('etag', '"rev-7"');
    return 7;
  }

  @Post()
  @Output('number')
  create(): number {
    return 5;
  }

  @Put('/:orderId')
  @Input(OrderIdDto)
  @Output('number')
  update(input: OrderIdDto): number {
    return input.orderId;
  }

  @Post('/async')
  @RawInput()
  @Output('number')
  queue(_input: unknown, ctx?: HandlerContext): number {
    if (httpPrefer.has('respond-async')) {
      ctx?.find(HTTP_RESPONSE)?.setStatus(202);
      httpPrefer.apply('respond-async');
      httpPrefer.apply('handling');
    }
    return 1;
  }
}

afterEach(async () => {
  pipeline.$testReset();
  httpServer.$testReset();
  provider.$testClear('http-server');
  config.$testReset();
  await testResets.$testRun();
});

describe('answer headers', () => {
  test('[server-t618] a 304 the handler set goes out without its body, with its headers', async () => {
    const memory = memoryServer([OrderController]);
    const reply = await memory.inject({ method: 'GET', path: '/orders-api/orders/unchanged' });
    assert.equal(reply.status, 304);
    assert.equal(reply.body, undefined);
    assert.equal(reply.headers['ETag'], 'W/"v1"');
  });

  test('[server-t443] the X- form and a provider`s name of an own header reach the call under the plain name', async () => {
    headerAliases.rename('X-Acme-Tenant-Id', 'Tenant-Id');
    const memory = memoryServer([OrderController]);
    const reply = await memory.inject({
      method: 'GET',
      path: '/orders-api/orders/seen',
      headers: {
        'X-Idempotency-Key': 'k-1',
        'X-Acme-Tenant-Id': 't-1',
        'X-Correlation-Id': 'corr-1',
      },
    });
    assert.equal(reply.status, 200);
    testMatch.like(JSON.parse(String(reply.body)), { key: 'k-1', tenant: 't-1', hasAlias: false });
    // The answer names the plain header only.
    assert.equal(reply.headers['Correlation-Id'], 'corr-1');
    assert.equal(reply.headers['X-Correlation-Id'], undefined);
  });

  test('[server-t444] Request-Timeout becomes the call`s deadline: sent on, aborting ctx.signal, 504 when it came too late', async () => {
    const memory = memoryServer([OrderController]);
    const seen = await memory.inject({
      method: 'GET',
      path: '/orders-api/orders/seen',
      headers: { 'Request-Timeout': '30', Via: '1.1 gateway' },
    });
    const { outgoing } = JSON.parse(String(seen.body)) as {
      outgoing: Record<string, string>;
    };
    const left = Number(outgoing['Request-Timeout']);
    assert.ok(left > 29 && left <= 30, String(left));
    // The hops of the call are carried on with this service as the last one (server-439).
    assert.ok(outgoing['Via']?.startsWith('1.1 gateway, 1.1 '), String(outgoing['Via']));
    const slow = await memory.inject({
      method: 'GET',
      path: '/orders-api/orders/slow',
      headers: { 'request-timeout': '0.05' },
    });
    assert.equal(slow.body, 'CallDeadlineError');
    const late = await memory.inject({
      method: 'GET',
      path: '/orders-api/orders/seen',
      headers: { 'Request-Timeout': '0' },
    });
    assert.equal(late.status, 504);
  });

  test('[server-t445] a page of a list links its neighbors with the query kept', async () => {
    const memory = memoryServer([OrderController]);
    const reply = await memory.inject({
      method: 'GET',
      path: '/orders-api/orders',
      query: { status: ['open', 'held'], limit: '2', offset: '2' },
    });
    assert.equal(reply.status, 200);
    assert.equal(
      reply.headers['Link'],
      '<?status=open&status=held&limit=2&offset=4>; rel="next", <?status=open&status=held&limit=2&offset=0>; rel="prev"',
    );
    testMatch.same(
      listLinks.of({}, { items: [], pagination: { limit: 5, offset: 0, more: true } }),
      [{ href: '?limit=5&offset=5', rel: 'next' }],
    );
    testMatch.same(
      listLinks.of({}, { items: [], pagination: { limit: 5, offset: 5, total: 10 } }),
      [{ href: '?limit=5&offset=0', rel: 'prev' }],
    );
    testMatch.same(listLinks.of({}, { items: [], pagination: {} }), []);
    testMatch.same(listLinks.of({}, [1, 2]), []);
  });

  test('[server-t446] the links of the whole API go on every answer, joined to the route`s own', async () => {
    answerLinks.add({
      href: '/orders-api/infra/openapi.json',
      rel: 'service-desc',
      type: 'application/json',
    });
    const memory = memoryServer([OrderController]);
    const reply = await memory.inject({ method: 'GET', path: '/orders-api/orders' });
    assert.equal(
      reply.headers['Link'],
      '<?limit=2&offset=4>; rel="next", <?limit=2&offset=0>; rel="prev", </orders-api/infra/openapi.json>; rel="service-desc"; type="application/json"',
    );
    const created = await memory.inject({ method: 'POST', path: '/orders-api/orders' });
    assert.equal(
      created.headers['Link'],
      '</orders-api/infra/openapi.json>; rel="service-desc"; type="application/json"',
    );
  });

  test('[server-t447] Prefer: return=minimal drops the body of a change and says so', async () => {
    const memory = memoryServer([OrderController]);
    const created = await memory.inject({
      method: 'POST',
      path: '/orders-api/orders',
      headers: { Prefer: 'return=minimal' },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body, undefined);
    assert.equal(created.headers['Preference-Applied'], 'return=minimal');
    assert.ok(String(created.headers['Vary']).includes('Prefer'));
    const updated = await memory.inject({
      method: 'PUT',
      path: '/orders-api/orders/7',
      headers: { prefer: 'return=minimal; foo=bar, wait=10' },
    });
    assert.equal(updated.status, 204);
    assert.equal(updated.headers['Preference-Applied'], 'return=minimal');
    const full = await memory.inject({
      method: 'PUT',
      path: '/orders-api/orders/7',
      headers: { prefer: 'return=representation' },
    });
    assert.equal(full.status, 200);
    assert.equal(full.body, 7);
    assert.equal(full.headers['Preference-Applied'], 'return=representation');
    // A GET has nothing to leave out.
    const listed = await memory.inject({
      method: 'GET',
      path: '/orders-api/orders',
      headers: { prefer: 'return=minimal' },
    });
    assert.equal(listed.status, 200);
    assert.equal(listed.headers['Preference-Applied'], undefined);
    const plain = await memory.inject({ method: 'POST', path: '/orders-api/orders' });
    assert.equal(plain.body, 5);
    assert.equal(plain.headers['Preference-Applied'], undefined);
  });

  test('[server-t448] a handler applies respond-async and answers 202; only sent preferences are named', async () => {
    testMatch.same(
      [...httpPrefer.parse('Respond-Async, wait=100, return="minimal"; x=1, wait=5')],
      [
        ['respond-async', ''],
        ['wait', '100'],
        ['return', 'minimal'],
      ],
    );
    const memory = memoryServer([OrderController]);
    const queued = await memory.inject({
      method: 'POST',
      path: '/orders-api/orders/async',
      headers: { Prefer: 'respond-async, wait=5' },
    });
    assert.equal(queued.status, 202);
    assert.equal(queued.headers['Preference-Applied'], 'respond-async');
    const direct = await memory.inject({ method: 'POST', path: '/orders-api/orders/async' });
    assert.equal(direct.status, 201);
    assert.equal(direct.headers['Preference-Applied'], undefined);
  });

  test('[server-t449] etag keeps the ETag a handler set and answers 304 by it; an untagged answer gets the weak hash', async () => {
    const memory = MemoryHttpProvider.create().http({ etag: true }).attach();
    httpServer.mount({ controllers: [OrderController] });
    const tagged = await memory.inject({ method: 'GET', path: '/orders/tagged' });
    assert.equal(tagged.status, 200);
    assert.equal(tagged.headers['etag'], '"rev-7"');
    assert.equal(tagged.headers['ETag'], undefined);
    const fresh = await memory.inject({
      method: 'GET',
      path: '/orders/tagged',
      headers: { 'If-None-Match': '"rev-7"' },
    });
    assert.equal(fresh.status, 304);
    assert.equal(fresh.headers['etag'], '"rev-7"');
    const stale = await memory.inject({
      method: 'GET',
      path: '/orders/tagged',
      headers: { 'If-None-Match': '"rev-6"' },
    });
    assert.equal(stale.status, 200);
    const plain = await memory.inject({ method: 'GET', path: '/orders' });
    assert.match(String(plain.headers['ETag']), /^W\/"/);
  });
});
