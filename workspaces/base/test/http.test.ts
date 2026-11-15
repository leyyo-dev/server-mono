import fs from 'node:fs';
import { Writable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  asl,
  CALL_REQUEST,
  callLanguage,
  config,
  ConflictError,
  correlation,
  defineAslRules,
  DeveloperError,
  ErrorDef,
  errorTexts,
  Field,
  Input,
  languagePolicy,
  MapErrorTextSource,
  MultipleError,
  Output,
  packageAssets,
  provider,
  stereotypes,
  type HandlerContext,
  Fqn,
  getFqn,
} from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import {
  Body,
  contract,
  Delete,
  EventStream,
  Get,
  Header,
  HttpApi,
  HttpList,
  HttpPagination,
  PageQuery,
  Path,
  Post,
  Query,
  routesOf,
  Status,
  Throws,
  Upload,
  Version,
  type HttpFile,
} from '@leyyo/common-http';
import {
  BodyTooLargeError,
  Controller,
  Download,
  errorReply,
  faasCall,
  HTTP_REQUEST,
  HTTP_RESPONSE,
  httpCall,
  HttpRouter,
  httpServer,
  HttpServerHost,
  httpBodyWriters,
  httpDownload,
  httpRedirect,
  httpStatic,
  InvalidBodyError,
  InvalidPathError,
  MemoryHttpProvider,
  MultipartForm,
  Redirect,
  parseForm,
  parseQuery,
  pipeStream,
  readBody,
  requestTarget,
  replyFinisher,
  replyPayload,
  TooManyPartsError,
  UploadTooLargeError,
  type HttpProviderRoute,
  type HttpReply,
} from '@leyyo/server';
import { OrderIdDto, memoryServer } from './fixtures.ts';

@ErrorDef({ message: 'Order {{orderId}} is locked' })
class OrderLockedError extends ConflictError {}

class OrderDto {
  @Field('integer') id!: number;
  @Field('text') title!: string;
}

class NewOrderDto {
  @Field('text') title!: string;
  @Header('Accept-Language') @Field('text | undefined') language?: string;
}

class OrderQuery extends PageQuery {
  @Field('text | undefined') title?: string;
}

class AvatarDto {
  @Path() @Field('integer') orderId!: number;
  @Body() @Field('text') caption!: string;
  @Upload({ maxSizeBytes: 10, types: ['image/png'] })
  @Field('leyyo.http.HttpFile')
  image!: HttpFile;
}

@HttpApi('/orders')
class OrderApi {
  @Get('/:orderId')
  @Input(OrderIdDto)
  @Output(OrderDto)
  @Throws(OrderLockedError)
  one(input: OrderIdDto): Promise<OrderDto> {
    return contract(input);
  }

  @Get()
  @Input(OrderQuery)
  @Output(HttpList.type(OrderDto))
  list(input: OrderQuery): Promise<HttpList<OrderDto>> {
    return contract(input);
  }

  @Post()
  @Input(NewOrderDto)
  @Output(OrderDto)
  create(input: NewOrderDto): Promise<OrderDto> {
    return contract(input);
  }

  @Delete('/:orderId')
  @Input(OrderIdDto)
  remove(input: OrderIdDto): Promise<void> {
    return contract(input);
  }

  @Post('/:orderId/avatar')
  @Input(AvatarDto)
  @Status(202)
  avatar(input: AvatarDto): Promise<{ size: number }> {
    return contract(input);
  }
}

const ORDERS = Array.from({ length: 30 }, (_v, index) => ({
  id: index + 1,
  title: `order ${String(index + 1)}`,
}));

@Controller()
class OrderController extends OrderApi {
  override one(input: OrderIdDto): Promise<OrderDto> {
    if (input.orderId === 13) {
      return Promise.reject(new OrderLockedError({ orderId: 13 }));
    }
    return Promise.resolve(Object.assign(new OrderDto(), ORDERS[input.orderId - 1]));
  }

  override list(input: OrderQuery): Promise<HttpList<OrderDto>> {
    const matching = ORDERS.filter((o) => input.title === undefined || o.title === input.title);
    return Promise.resolve(
      HttpList.of(matching.slice(input.offset, input.offset + input.limit), {
        limit: input.limit,
        offset: input.offset,
        total: matching.length,
      }),
    );
  }

  override create(input: NewOrderDto, ctx?: HandlerContext): Promise<OrderDto> {
    ctx?.find(HTTP_RESPONSE)?.setHeader('Content-Language', input.language ?? 'en');
    return Promise.resolve(Object.assign(new OrderDto(), { id: 31, title: input.title }));
  }

  override remove(): Promise<void> {
    return Promise.resolve();
  }

  override avatar(input: AvatarDto): Promise<{ size: number }> {
    return Promise.resolve({ size: input.image.size });
  }
}

const file = (size: number, type: string): HttpFile => new File(['x'.repeat(size)], 'a', { type });

const server = (): MemoryHttpProvider => memoryServer([OrderController]);

afterEach(() => {
  errorTexts.$testReset();
  callLanguage.$testReset();
  languagePolicy.$testReset();
  correlation.$testReset();
  config.$testReset();
  httpServer.$testReset();
  provider.$testClear('http-server');
});

/** The developer error `fn` throws. */
const thrown = (fn: () => unknown): DeveloperError => testTool.errorOf(fn) as DeveloperError;

describe('[1.1] contract', () => {
  it('[1.1.1] routes carry the base path, method, parameters, status, errors and types', () => {
    const routes = routesOf(OrderApi);
    expect(routes.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /orders/:orderId',
      'GET /orders',
      'POST /orders',
      'DELETE /orders/:orderId',
      'POST /orders/:orderId/avatar',
    ]);
    expect(routes[0]).toMatchObject({ params: ['orderId'], throws: [OrderLockedError] });
    expect(routes[0]?.inputClass).toBe(OrderIdDto);
    expect(routes[4]?.status).toBe(202);
    // A controller inherits the routes of its contract.
    expect(routesOf(OrderController)).toHaveLength(5);
  });

  it('[1.1.2] a field has one source, paths are checked, a contract method never runs', () => {
    const twoSources = () => {
      class Both {
        @Query() @Body() @Field('text') x!: string;
      }
      return routesOf(Both);
    };
    expect(thrown(twoSources).code).toBe('leyyo.core.decorator.conflict');
    expect(thrown(() => Get('orders/x y')).code).toBe('leyyo.http.invalid-path');
    expect(thrown(() => contract()).code).toBe('leyyo.http.not-implemented');
  });

  it('[1.1.3] a list sends only the paging it is given; an unpaged list sends an empty pagination', () => {
    const json = (list: HttpList<number>): unknown => JSON.parse(JSON.stringify(list));
    expect(json(HttpList.of([1, 2]))).toEqual({ items: [1, 2], pagination: {} });
    expect(json(HttpList.of([1], { limit: 5, more: true }))).toEqual({
      items: [1],
      pagination: { limit: 5, more: true },
    });
    expect(HttpList.of([], { limit: 5, offset: 0, total: 0 })).toMatchObject({
      items: [],
      pagination: { limit: 5, offset: 0, total: 0 },
    });
  });

  it('[1.1.4] the list types have stable names', () => {
    expect(getFqn(HttpList)).toBe('leyyo.http.HttpList');
    expect(getFqn(HttpPagination)).toBe('leyyo.http.HttpPagination');
  });
});

describe('[1.2] server', () => {
  it('[1.2.1] reads the path, the query and the body; statuses follow the method', async () => {
    const memory = server();
    expect(httpServer.routes[0]).toEqual({ method: 'GET', path: '/orders-api/orders/:orderId' });
    expect(await memory.inject({ method: 'GET', path: '/orders-api/orders/2' })).toMatchObject({
      status: 200,
      body: { id: 2, title: 'order 2' },
    });
    expect(
      await memory.inject({ method: 'POST', path: '/orders-api/orders', body: { title: 'new' } }),
    ).toMatchObject({ status: 201, body: { id: 31, title: 'new' } });
    expect(await memory.inject({ method: 'DELETE', path: '/orders-api/orders/2' })).toMatchObject({
      status: 204,
      body: undefined,
    });
  });

  it('[1.2.2] headers come in by their source and go out from the handler; the correlation id is kept', async () => {
    const memory = server();
    const reply = await memory.inject({
      method: 'POST',
      path: '/orders-api/orders',
      headers: { 'Accept-Language': 'tr', 'Correlation-Id': 'abc-123' },
      body: { title: 'yeni' },
    });
    expect(reply.headers).toMatchObject({ 'Content-Language': 'tr', 'Correlation-Id': 'abc-123' });
  });

  it('[1.2.3] a list is the items and pagination envelope; paging is corrected, never refused', async () => {
    const memory = server();
    const reply = await memory.inject({
      method: 'GET',
      path: '/orders-api/orders?limit=500&offset=25',
    });
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ pagination: { limit: 100, offset: 25, total: 30 } });
    expect((reply.body as { items: unknown[] }).items.length).toBe(5);
    expect(reply.headers['Total-Count']).toBeUndefined();
    expect(reply.headers['Result-Offset']).toBeUndefined();
    const first = await memory.inject({
      method: 'GET',
      path: '/orders-api/orders?title=order%203',
    });
    expect(first.body).toEqual({
      items: [{ id: 3, title: 'order 3' }],
      pagination: { limit: 20, offset: 0, total: 1 },
    });
  });

  it('[1.2.4] errors answer with their status and public body', async () => {
    const memory = server();
    expect(await memory.inject({ method: 'GET', path: '/orders-api/orders/13' })).toMatchObject({
      status: 409,
      body: { name: 'OrderLockedError' },
    });
    expect((await memory.inject({ method: 'GET', path: '/orders-api/orders/x' })).status).toBe(422);
    expect(await memory.inject({ method: 'GET', path: '/orders-api/nothing' })).toMatchObject({
      status: 404,
      body: { name: 'leyyo.http.RouteNotFoundError' },
    });
  });

  it('[1.2.5] uploads are checked for size and media type', async () => {
    const memory = server();
    const send = (image: HttpFile) =>
      memory.inject({
        method: 'POST',
        path: '/orders-api/orders/1/avatar',
        body: { caption: 'front' },
        files: { image: [image] },
      });
    expect(await send(file(4, 'image/png'))).toMatchObject({ status: 202, body: { size: 4 } });
    expect((await send(file(40, 'image/png'))).status).toBe(413);
    expect((await send(file(4, 'text/plain'))).status).toBe(422);
  });

  it('[1.2.6] the lifecycle mounts the routes and starts the server when the application is ready', async () => {
    const memory = MemoryHttpProvider.create().attach();
    const lifecycle = testTool.lifecycle([HttpServerHost]);
    onTestFinished(async () => {
      await lifecycle.stop();
    });
    await lifecycle.start();
    expect(httpServer.routes.length).toBeGreaterThan(0);
    expect((await memory.inject({ method: 'GET', path: '/orders/1' })).status).toBe(200);
  });

  it('[1.2.7] setup mistakes stop the start: no server, a route twice, an unknown path parameter', () => {
    expect(thrown(() => httpServer.mount({ controllers: [OrderController] })).code).toBe(
      'leyyo.http.no-server',
    );
    MemoryHttpProvider.create().attach();
    @Controller()
    class Twice extends OrderApi {}
    expect(thrown(() => httpServer.mount({ controllers: [OrderController, Twice] })).code).toBe(
      'leyyo.http.duplicate-route',
    );
    httpServer.$testReset();
    class BadPathDto {
      @Path() @Field('integer') id!: number;
    }
    @Controller({ path: '/bad' })
    class Bad {
      @Get('/:other')
      @Input(BadPathDto)
      one(): string {
        return 'x';
      }
    }
    expect(thrown(() => httpServer.mount({ controllers: [Bad] })).code).toBe(
      'leyyo.http.unknown-path-param',
    );
  });
});

describe('[1.3] router', () => {
  const route = (path: string): HttpProviderRoute => ({
    method: 'GET',
    path,
    handle: () => Promise.reject(new DeveloperError('test.not-called', 'not called')),
  });

  it('[1.3.1] caches matches and misses per router; a new route drops the cache', () => {
    const router = new HttpRouter();
    const orders = route('/orders/:orderId');
    router.add(orders);
    const first = router.match('GET', '/orders/7');
    expect(first).toMatchObject({ route: orders, params: { orderId: '7' } });
    expect(router.match('GET', '/orders/7')).toBe(first);
    expect(router.match('GET', '/users')).toBeUndefined();
    expect(new HttpRouter().match('GET', '/orders/7')).toBeUndefined();
    const users = route('/users');
    router.add(users);
    expect(router.match('GET', '/users')?.route).toBe(users);
  });

  it('[1.3.3] a path parameter that is not valid percent-encoding is a 400, not a URIError', () => {
    const router = new HttpRouter();
    router.add(route('/items/:itemId'));
    expect(router.match('GET', '/items/%C3%A7')?.params).toEqual({ itemId: 'ç' });
    expect(() => router.match('GET', '/items/%E0%A4%A')).toThrow(InvalidPathError);
  });

  it('[1.3.2] every caller gets its own copy of a cached query', () => {
    const first = parseQuery('?tag=a&tag=b&q=x');
    expect(first).toEqual({ tag: ['a', 'b'], q: 'x' });
    first['q'] = 'changed';
    expect(parseQuery('?tag=a&tag=b&q=x')).toEqual({ tag: ['a', 'b'], q: 'x' });
  });
});

describe('[1.4] dispatch', () => {
  it('[1.4.1] answers a request through the mounted routes without a network; 404 without a route', async () => {
    server();
    const reply = await httpServer.dispatch({
      method: 'GET',
      path: '/orders-api/orders/2',
      query: {},
      headers: { 'correlation-id': 'bulk-1' },
      body: undefined,
      files: {},
    });
    expect(reply).toMatchObject({ status: 200, body: { id: 2, title: 'order 2' } });
    expect(reply.headers['Correlation-Id']).toBe('bulk-1');
    const missing = await httpServer.dispatch({
      method: 'GET',
      path: '/orders-api/nothing',
      query: {},
      headers: {},
      body: undefined,
      files: {},
    });
    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({ name: 'leyyo.http.RouteNotFoundError' });
  });

  it('[1.4.2] answers a route added with addRoute, through the provider and dispatch alike', async () => {
    const memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    httpServer.addRoute({
      method: 'POST',
      path: '/orders-api/graphql',
      handle: () => Promise.resolve({ status: 200, headers: {}, body: { data: 'ok' } }),
    });
    httpServer.mount({ controllers: [OrderController] });
    expect(httpServer.routes).toContainEqual({ method: 'POST', path: '/orders-api/graphql' });
    expect((await memory.inject({ method: 'POST', path: '/orders-api/graphql' })).body).toEqual({
      data: 'ok',
    });
    const reply = await httpServer.dispatch({
      method: 'POST',
      path: '/orders-api/graphql',
      query: {},
      headers: {},
      body: {},
      files: {},
    });
    expect(reply.body).toEqual({ data: 'ok' });
  });

  it('[1.4.3] refuses an added route twice, or one without a server', () => {
    const route = {
      method: 'POST' as const,
      path: '/graphql',
      handle: () => Promise.resolve({ status: 200, headers: {}, body: undefined }),
    };
    expect(
      thrown(() => {
        httpServer.addRoute(route);
      }).code,
    ).toBe('leyyo.http.no-server');
    MemoryHttpProvider.create().attach();
    httpServer.addRoute(route);
    expect(
      thrown(() => {
        httpServer.addRoute(route);
      }).code,
    ).toBe('leyyo.http.duplicate-route');
  });

  it('[1.4.4] a path parameter that is not valid percent-encoding answers 400, never throws', async () => {
    server();
    const reply = await httpServer.dispatch({
      method: 'GET',
      path: '/orders-api/orders/%E0%A4%A',
      query: {},
      headers: {},
      body: undefined,
      files: {},
    });
    expect(reply.status).toBe(400);
    expect(reply.body).toMatchObject({ name: 'leyyo.http.InvalidPathError' });
  });
});

describe('[1.5] correlation header', () => {
  it('[1.5.1] a renamed header is read and written under its name; the default one is not read', async () => {
    correlation.configure({ header: 'Request-Id' });
    const memory = server();
    const reply = await memory.inject({
      method: 'GET',
      path: '/orders-api/orders/2',
      headers: { 'request-id': 'req-9' },
    });
    expect(reply.headers['Request-Id']).toBe('req-9');
    expect(reply.headers['Correlation-Id']).toBeUndefined();
    const other = await memory.inject({
      method: 'GET',
      path: '/orders-api/orders/2',
      headers: { 'Correlation-Id': 'abc-123' },
    });
    expect(other.headers['Request-Id']).not.toBe('abc-123');
  });

  it('[1.5.2] CORRELATION=off reads nothing and writes no header; error bodies still carry the id', async () => {
    const env: Record<string, string> = { CORRELATION: 'off' };
    config.load({ sources: [testTool.source(env)] });
    const memory = server();
    const reply = await memory.inject({
      method: 'GET',
      path: '/orders-api/orders/13',
      headers: { 'Correlation-Id': 'abc-123' },
    });
    expect(reply.status).toBe(409);
    expect(reply.headers['Correlation-Id']).toBeUndefined();
    const body = reply.body as { correlation?: unknown };
    expect(typeof body.correlation).toBe('string');
    expect(body.correlation).not.toBe('abc-123');
  });
});

describe('[1.6] middleware options', () => {
  it('[1.6.1] url-encoded bodies are fields like a query; repeated fields are lists', async () => {
    const read = await readBody(
      new TextEncoder().encode('tag=a&tag=b&title=x+y&empty='),
      { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' },
      { bodyLimitBytes: 100, uploadLimitBytes: 100 },
    );
    expect(read.body).toEqual({ tag: ['a', 'b'], title: 'x y', empty: '' });
  });

  it('[1.6.2] CORS credentials with any origin stop the start', () => {
    const setup = MemoryHttpProvider.create().http({ cors: { origins: '*', credentials: true } });
    expect(thrown(() => setup.attach()).code).toBe('leyyo.http.cors-credentials-any-origin');
  });

  it("[1.6.3] helmet's options pass through; the handler's own headers win", async () => {
    const memory = MemoryHttpProvider.create()
      .http({
        contextPath: 'orders-api',
        securityHeaders: { frameguard: { action: 'deny' }, hsts: false },
        cors: { origins: (origin) => origin.endsWith('.example.com') },
      })
      .attach();
    httpServer.mount({ controllers: [OrderController] });
    const reply = await memory.inject({
      method: 'POST',
      path: '/orders-api/orders',
      headers: { Origin: 'https://app.example.com', 'Accept-Language': 'tr' },
      body: { title: 'x' },
    });
    expect(reply.headers).toMatchObject({
      'X-Frame-Options': 'DENY',
      'Access-Control-Allow-Origin': 'https://app.example.com',
      'Content-Language': 'tr',
    });
    expect(reply.headers['Strict-Transport-Security']).toBeUndefined();
    expect(reply.headers['Access-Control-Allow-Credentials']).toBeUndefined();
  });
});

class LangDto {
  @Path() @Field('text') lang!: string;
  @Query() @Field('boolean | undefined') multi?: boolean;
}

/** Sets the call's language as a caller middleware would, then fails. */
@Controller({ path: '/lang' })
class LangController {
  @Get('/:lang')
  @Input(LangDto)
  fail(input: LangDto): Promise<void> {
    callLanguage.set(input.lang);
    if (input.multi === true) {
      return Promise.reject(
        MultipleError.of([
          new OrderLockedError({ orderId: 1 }),
          new OrderLockedError({ orderId: 2 }),
        ]),
      );
    }
    return Promise.reject(new OrderLockedError({ orderId: 5 }));
  }
}

const TEXTS = new MapErrorTextSource({
  tr: {
    OrderLockedError: 'Sipariş {{orderId}} kilitli',
    MultipleError: 'Birden çok hata',
    'leyyo.http.RouteNotFoundError': '{{method}} {{path}} için yol yok',
  },
});

function langServer(): MemoryHttpProvider {
  const memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
  httpServer.mount({ controllers: [LangController] });
  return memory;
}

describe('[1.7] error texts', () => {
  it("[1.7.1] an error answers in the call's language, with Content-Language", async () => {
    errorTexts.use(TEXTS);
    const memory = langServer();
    const reply = await memory.inject({ method: 'GET', path: '/orders-api/lang/tr-TR' });
    expect(reply.status).toBe(409);
    expect(reply.headers['Content-Language']).toBe('tr');
    expect(reply.body).toMatchObject({
      name: 'OrderLockedError',
      message: 'Sipariş 5 kilitli',
      params: { orderId: 5 },
    });
    const english = await memory.inject({ method: 'GET', path: '/orders-api/lang/de' });
    expect(english.body).toMatchObject({ message: 'Order 5 is locked' });
  });

  it('[1.7.2] the items of a multiple error are localized one by one', async () => {
    errorTexts.use(TEXTS);
    const reply = await langServer().inject({
      method: 'GET',
      path: '/orders-api/lang/tr?multi=true',
    });
    expect(reply.body).toMatchObject({
      message: 'Birden çok hata',
      items: [{ message: 'Sipariş 1 kilitli' }, { message: 'Sipariş 2 kilitli' }],
    });
  });

  it('[1.7.3] without error texts the answer is as before; no route answers in the default language', async () => {
    const memory = langServer();
    const plain = await memory.inject({ method: 'GET', path: '/orders-api/lang/tr' });
    expect(plain.headers['Content-Language']).toBeUndefined();
    expect(plain.body).toMatchObject({ message: 'Order 5 is locked' });
    errorTexts.use(TEXTS);
    callLanguage.setDefault('tr');
    const missing = await memory.inject({ method: 'GET', path: '/orders-api/nothing' });
    expect(missing.status).toBe(404);
    expect(missing.headers['Content-Language']).toBe('tr');
    expect(missing.body).toMatchObject({ message: 'GET /orders-api/nothing için yol yok' });
  });

  it('[1.7.4] 5xx answers keep their hidden message', () => {
    errorTexts.use(new MapErrorTextSource({ tr: { DeveloperError: 'Geliştirici hatası' } }));
    callLanguage.setDefault('tr');
    const reply = errorReply(new DeveloperError('test.broken'));
    expect(reply.status).toBe(500);
    expect(reply.headers['Content-Language']).toBeUndefined();
    expect(reply.body).toMatchObject({ name: 'InternalError', message: 'Internal error' });
  });

  it('[1.7.5] a locale accepted by a locale package is the Content-Language; texts of its base', async () => {
    errorTexts.use(TEXTS);
    languagePolicy.use({
      accept: (tag) => new Intl.Locale(tag).toString(),
      negotiate: (header) => header,
      languageOf: (tag) => new Intl.Locale(tag).language,
    });
    const reply = await langServer().inject({
      method: 'GET',
      path: '/orders-api/lang/tr-TR-x-legal',
    });
    expect(reply.headers['Content-Language']).toBe('tr-TR-x-legal');
    expect(reply.body).toMatchObject({ message: 'Sipariş 5 kilitli' });
  });
});

describe('[1.8] stereotypes', () => {
  it('[1.8.1] a controller has the stereotype controller, also when it extends a contract', () => {
    expect(stereotypes.of(OrderController)?.kind).toBe('controller');
    expect(stereotypes.of(LangController)?.kind).toBe('controller');
  });
});

@Controller({ path: '/calls' })
class CallController {
  @Get('/:callId')
  read(_input: unknown, ctx: HandlerContext): Promise<Record<string, unknown>> {
    return Promise.resolve({
      method: httpCall.method,
      route: httpCall.route,
      path: httpCall.path,
      invocationId: faasCall.invocationId ?? null,
      isColdStart: faasCall.isColdStart ?? null,
      requestInScope: asl.find(HTTP_REQUEST) !== undefined,
      requestInCtx: ctx.get(HTTP_REQUEST).path,
      callRequestIsRequest: ctx.find(CALL_REQUEST) === ctx.get(HTTP_REQUEST),
      responseInCtx: ctx.find(HTTP_RESPONSE) !== undefined,
      tenantId: callTenant.tenantId ?? null,
    });
  }
}

/** A propagated field, as a service declares one. */
const callTenant = defineAslRules<{ tenantId: string }>('test.server.Tenant', {
  tenantId: { type: 'text', propagate: true },
});

describe('[1.9] call fields', () => {
  it('[1.9.1] the method, the route template and the raw path are in the context', async () => {
    const memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    httpServer.mount({ controllers: [CallController] });
    const reply = await memory.inject({ method: 'GET', path: '/orders-api/calls/7?x=1' });
    expect(reply.body).toMatchObject({
      method: 'GET',
      route: '/orders-api/calls/:callId',
      path: '/orders-api/calls/7',
      invocationId: null,
      isColdStart: null,
    });
  });

  it('[1.9.2] the request and the answer are in the handler context only, not in the call scope', async () => {
    const memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    httpServer.mount({ controllers: [CallController] });
    const reply = await memory.inject({ method: 'GET', path: '/orders-api/calls/7' });
    expect(reply.body).toMatchObject({
      requestInScope: false,
      requestInCtx: '/orders-api/calls/7',
      callRequestIsRequest: true,
      responseInCtx: true,
    });
  });

  it('[1.9.3] a function invocation writes its id; only the first one is a cold start', async () => {
    const memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    httpServer.mount({ controllers: [CallController] });
    const invoke = (invocationId: string) =>
      memory.dispatch({
        method: 'GET',
        path: '/orders-api/calls/7',
        query: {},
        headers: {},
        body: undefined,
        files: {},
        faas: { invocationId },
      });
    expect((await invoke('inv-1')).body).toMatchObject({
      invocationId: 'inv-1',
      isColdStart: true,
    });
    expect((await invoke('inv-2')).body).toMatchObject({
      invocationId: 'inv-2',
      isColdStart: false,
    });
  });
});

describe('[1.10] propagation', () => {
  it('[1.10.1] the fields of the baggage header are set in the call context', async () => {
    const memory = MemoryHttpProvider.create()
      .http({ contextPath: 'orders-api', isBaggageTrusted: true })
      .attach();
    httpServer.mount({ controllers: [CallController] });
    const reply = await memory.inject({
      method: 'GET',
      path: '/orders-api/calls/7',
      headers: { baggage: 'test.server.Tenant.tenantId=%22t-3%22,other=1' },
    });
    expect(reply.body).toMatchObject({ tenantId: 't-3' });
  });

  it('[1.10.2] the baggage header is not read by default; SERVER_IS_BAGGAGE_TRUSTED turns it on', async () => {
    const call = (memory: MemoryHttpProvider) =>
      memory.inject({
        method: 'GET',
        path: '/orders-api/calls/7',
        headers: { baggage: 'test.server.Tenant.tenantId=%22t-3%22' },
      });
    const untrusted = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    httpServer.mount({ controllers: [CallController] });
    expect((await call(untrusted)).body).toMatchObject({ tenantId: null });
    httpServer.$testReset();
    provider.$testClear('http-server');
    const env: Record<string, string> = { SERVER_IS_BAGGAGE_TRUSTED: 'true' };
    config.load({ sources: [testTool.source(env)] });
    const trusted = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    httpServer.mount({ controllers: [CallController] });
    expect((await call(trusted)).body).toMatchObject({ tenantId: 't-3' });
    httpServer.$testReset();
    provider.$testClear('http-server');
    const refused = MemoryHttpProvider.create()
      .http({ contextPath: 'orders-api', isBaggageTrusted: false })
      .attach();
    httpServer.mount({ controllers: [CallController] });
    expect((await call(refused)).body).toMatchObject({ tenantId: null });
  });
});

describe('[1.11] reserved path', () => {
  /** A controller of the application at `path`, with one `GET` route. */
  const appController = (path: string) => {
    @Controller({ path })
    class AppController {
      @Get()
      one(): string {
        return 'app';
      }
    }
    return AppController;
  };

  const route = (path: string): HttpProviderRoute => ({
    method: 'POST',
    path,
    handle: () => Promise.resolve({ status: 200, headers: {}, body: undefined }),
  });

  it('[1.11.1] a controller of the application under /leyyo/ stops the start, /leyyo itself too', () => {
    MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    const error = thrown(() => httpServer.mount({ controllers: [appController('/leyyo/x')] }));
    expect(error.code).toBe('leyyo.http.reserved-path');
    expect(error.params).toMatchObject({
      path: '/orders-api/leyyo/x',
      method: 'GET',
      target: 'AppController.one',
    });
    for (const path of ['/leyyo', '/leyyo/', '/Leyyo/x']) {
      httpServer.$testReset();
      expect(thrown(() => httpServer.mount({ controllers: [appController(path)] })).code).toBe(
        'leyyo.http.reserved-path',
      );
    }
  });

  it('[1.11.2] /leyyoish and /api/leyyo are routes of the application', async () => {
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [appController('/leyyoish'), appController('/api/leyyo')] });
    expect((await memory.inject({ method: 'GET', path: '/leyyoish' })).body).toBe('app');
    expect((await memory.inject({ method: 'GET', path: '/api/leyyo' })).body).toBe('app');
  });

  it('[1.11.3] the context path shifts the prefix: /leyyo/ is below it', () => {
    MemoryHttpProvider.create().http({ contextPath: 'api' }).attach();
    expect(thrown(() => httpServer.mount({ controllers: [appController('/leyyo')] })).code).toBe(
      'leyyo.http.reserved-path',
    );
    httpServer.$testReset();
    provider.$testClear('http-server');
    MemoryHttpProvider.create().http({ contextPath: 'leyyo' }).attach();
    httpServer.mount({ controllers: [appController('/orders')] });
    expect(httpServer.routes).toEqual([{ method: 'GET', path: '/leyyo/orders' }]);
  });

  it('[1.11.4] a controller with an FQN under leyyo. may serve /leyyo/; another FQN may not', async () => {
    // Made here, not in the suite: the lifecycle test mounts every controller of the registry.
    @Fqn('leyyo.server.test.ReservedController')
    @Controller({ path: '/leyyo/scheduler' })
    class LeyyoController {
      @Get('/jobs')
      jobs(): string {
        return 'leyyo';
      }
    }
    @Fqn('com.acme.orders.LeyyoLikeController')
    @Controller({ path: '/leyyo/orders' })
    class AcmeController {
      @Get()
      one(): string {
        return 'acme';
      }
    }
    const memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    httpServer.mount({ controllers: [LeyyoController] });
    expect(getFqn(LeyyoController)).toBe('leyyo.server.test.ReservedController');
    const reply = await memory.inject({ method: 'GET', path: '/orders-api/leyyo/scheduler/jobs' });
    expect(reply.body).toBe('leyyo');
    httpServer.$testReset();
    expect(thrown(() => httpServer.mount({ controllers: [AcmeController] })).code).toBe(
      'leyyo.http.reserved-path',
    );
  });

  it('[1.11.5] an added route under /leyyo/ (below the context path) is refused', () => {
    MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    const error = thrown(() => {
      httpServer.addRoute(route('/orders-api/leyyo/graphql'));
    });
    expect(error.code).toBe('leyyo.http.reserved-path');
    expect(error.params).toMatchObject({
      path: '/orders-api/leyyo/graphql',
      method: 'POST',
      target: 'httpServer.addRoute',
    });
    expect(
      thrown(() => {
        httpServer.addRoute(route('/orders-api/leyyo'));
      }).code,
    ).toBe('leyyo.http.reserved-path');
    httpServer.addRoute(route('/orders-api/leyyoish'));
    httpServer.addRoute(route('/orders-api/graphql'));
    expect(httpServer.routes.map((r) => r.path)).toEqual([
      '/orders-api/leyyoish',
      '/orders-api/graphql',
    ]);
  });

  it('[1.11.6] a route handed to the provider directly is checked too; a Leyyo owner may', async () => {
    const memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    const error = thrown(() => {
      memory.addRoute(route('/orders-api/leyyo/docs'));
    });
    expect(error.code).toBe('leyyo.http.reserved-path');
    expect(error.params['path']).toBe('/orders-api/leyyo/docs');
    expect(String(error.params['target'])).toMatch(/\.addRoute$/);
    @Fqn('leyyo.server.test.DocsOwner')
    class DocsOwner {}
    memory.addRoute({ ...route('/orders-api/leyyo/docs'), owner: DocsOwner });
    expect((await memory.inject({ method: 'POST', path: '/orders-api/leyyo/docs' })).status).toBe(
      200,
    );
  });

  it('[1.11.7] an upgrade under /leyyo/ is refused before anything else', () => {
    const memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    const error = thrown(() => {
      memory.addUpgrade({ path: '/orders-api/leyyo/ws', handle: () => undefined });
    });
    expect(error.code).toBe('leyyo.http.reserved-path');
    expect(error.params['method']).toBeUndefined();
  });
});

class SearchFilter {
  @Field('text') status!: string;
  @Field('text | undefined') city?: string;
}

class SearchInput {
  @Field(SearchFilter) filter!: SearchFilter;
  @Field('List<text>') tags!: string[];
}

@Controller({ path: '/search' })
class SearchController {
  @Get()
  @Input(SearchInput)
  @Output(SearchInput)
  find(input: SearchInput): SearchInput {
    return input;
  }
}

describe('[1.12] nested query', () => {
  it('[1.12.1] query: nested turns brackets and dots into objects and lists', async () => {
    const memory = MemoryHttpProvider.create().http({ query: 'nested' }).attach();
    httpServer.mount({ controllers: [SearchController] });
    const reply = await memory.inject({
      method: 'GET',
      path: '/search?filter[status]=open&filter.city=izmir&tags[]=a&tags[]=b',
    });
    expect(reply.body).toEqual({ filter: { status: 'open', city: 'izmir' }, tags: ['a', 'b'] });
  });

  it('[1.12.2] a prototype key of the query is never set', async () => {
    const memory = MemoryHttpProvider.create().http({ query: 'nested' }).attach();
    httpServer.mount({ controllers: [SearchController] });
    const reply = await memory.inject({
      method: 'GET',
      path: '/search?filter[status]=open&__proto__[polluted]=1&tags=a',
    });
    expect(reply.status).toBe(200);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });
});

interface Invoice {
  readonly no: number;
  readonly pdf: Uint8Array;
}

@Controller({ path: '/files' })
class FileController {
  @Get('/report')
  @Download({ fileName: 'rapor ş.csv', contentType: 'text/csv' })
  report(): string {
    return 'a,b';
  }

  @Get('/invoice')
  @Download({
    fileName: (r: Invoice) => `invoice-${String(r.no)}.pdf`,
    content: (r: Invoice) => r.pdf,
    contentType: 'application/pdf',
    isInline: true,
  })
  invoice(): Invoice {
    return { no: 7, pdf: new Uint8Array([37, 80, 68, 70]) };
  }

  @Get('/export')
  export(_input: unknown, ctx?: HandlerContext): Uint8Array {
    if (ctx !== undefined) {
      httpDownload.attach(ctx, { fileName: `export-${String(3)}.bin` });
    }
    return new Uint8Array([1, 2, 3]);
  }
}

describe('[1.13] downloads', () => {
  function files(): MemoryHttpProvider {
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [FileController] });
    return memory;
  }

  it('[1.13.1] @Download with a fixed name sends the text as a file, the name encoded', async () => {
    const reply = await files().inject({ method: 'GET', path: '/files/report' });
    expect(reply.body).toBe('a,b');
    expect(reply.contentType).toBe('text/csv');
    expect(reply.headers['Content-Disposition']).toBe(
      `attachment; filename="rapor ?.csv"; filename*=UTF-8''rapor%20%C5%9F.csv`,
    );
  });

  it('[1.13.2] the name and the bytes can come from the result of the method', async () => {
    const reply = await files().inject({ method: 'GET', path: '/files/invoice' });
    expect(reply.body).toEqual(new Uint8Array([37, 80, 68, 70]));
    expect(reply.contentType).toBe('application/pdf');
    expect(reply.headers['Content-Disposition']).toBe('inline; filename=invoice-7.pdf');
  });

  it('[1.13.3] httpDownload.attach names the file inside the handler; bytes default to octet-stream', async () => {
    const reply = await files().inject({ method: 'GET', path: '/files/export' });
    expect(reply.body).toEqual(new Uint8Array([1, 2, 3]));
    expect(reply.contentType).toBe('application/octet-stream');
    expect(reply.headers['Content-Disposition']).toBe('attachment; filename=export-3.bin');
  });
});

@Controller({ path: '/big' })
class BigController {
  @Get()
  big(): { items: string[] } {
    return { items: Array.from({ length: 300 }, (_v, i) => `item-${String(i)}`) };
  }
}

describe('[1.14] what the server does to an answer', () => {
  function big(options: Record<string, unknown>): MemoryHttpProvider {
    const memory = MemoryHttpProvider.create().http(options).attach();
    httpServer.mount({ controllers: [BigController] });
    return memory;
  }

  it('[1.14.1] compression picks the first offered encoding the client accepts', async () => {
    const memory = big({ compression: true });
    const brotli = await memory.inject({
      method: 'GET',
      path: '/big',
      headers: { 'Accept-Encoding': 'gzip, br' },
    });
    expect(brotli.headers['Content-Encoding']).toBe('br');
    expect(brotli.headers['Vary']).toBe('Accept-Encoding');
    const text = brotliDecompressSync(brotli.body as Uint8Array).toString('utf8');
    expect((JSON.parse(text) as { items: string[] }).items).toHaveLength(300);
    const gzip = await memory.inject({
      method: 'GET',
      path: '/big',
      headers: { 'Accept-Encoding': 'gzip, br;q=0' },
    });
    expect(gzip.headers['Content-Encoding']).toBe('gzip');
    const none = await memory.inject({ method: 'GET', path: '/big' });
    expect(none.headers['Content-Encoding']).toBeUndefined();
  });

  it('[1.14.2] etag answers 304 to If-None-Match with the same tag', async () => {
    const memory = big({ etag: true });
    const first = await memory.inject({ method: 'GET', path: '/big' });
    const etag = first.headers['ETag'] as string;
    expect(etag).toMatch(/^W\/"/);
    const again = await memory.inject({
      method: 'GET',
      path: '/big',
      headers: { 'If-None-Match': etag },
    });
    expect(again.status).toBe(304);
    expect(again.body).toBeUndefined();
  });

  it('[1.14.3] serverTiming writes the time of the call', async () => {
    const reply = await big({ serverTiming: true }).inject({ method: 'GET', path: '/big' });
    expect(reply.headers['Server-Timing']).toMatch(/^app;dur=\d+\.\d$/);
  });

  it('[1.14.4] a body that is not text (a file) is read as bytes', async () => {
    const read = await readBody(
      new Uint8Array([0, 255, 1]),
      { 'content-type': 'application/octet-stream' },
      { bodyLimitBytes: 100, uploadLimitBytes: 100 },
    );
    expect(read.body).toEqual(new Uint8Array([0, 255, 1]));
  });

  it('[1.14.5] compression runs off the event loop', async () => {
    const body = { text: 'leyyo '.repeat(2_000_000) };
    const reply = { status: 200, headers: {}, body };
    const request = {
      method: 'GET',
      path: '/big',
      headers: { 'accept-encoding': 'gzip' },
    } as unknown as Parameters<typeof replyFinisher.finish>[1];
    const settings = { compression: { encodings: ['gzip'] }, isEtag: false, isServerTiming: false };
    let hasTicked = false;
    const finishing = replyFinisher.finish(reply, request, settings as never, 1);
    setImmediate(() => {
      hasTicked = true;
    });
    const finished = await finishing;
    expect(hasTicked).toBe(true);
    expect(finished.headers['Content-Encoding']).toBe('gzip');
    expect(JSON.parse(gunzipSync(finished.body as Uint8Array).toString('utf8'))).toEqual(body);
  });
});

let probePath = 'ops/probes';

@Controller({ path: () => probePath })
class ProbeController {
  @Get('/live')
  live(): { status: string } {
    return { status: 'UP' };
  }
}

describe('[1.15] a base path read at mount', () => {
  it('[1.15.1] a controller path given as a function is read when the routes are mounted', async () => {
    probePath = 'k8s';
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [ProbeController] });
    expect((await memory.inject({ method: 'GET', path: '/k8s/live' })).body).toEqual({
      status: 'UP',
    });
    expect((await memory.inject({ method: 'GET', path: '/ops/probes/live' })).status).toBe(404);
  });
});

class PageDto {
  @Field('text') title!: string;
}

@Controller({ path: '/pages' })
class PageController {
  @Get('/home')
  @Output(PageDto)
  home(): PageDto {
    return { title: 'Home', secret: 'x' } as PageDto;
  }

  @Get('/empty')
  empty(): void {
    return undefined;
  }

  @Get('/broken')
  broken(): void {
    throw new OrderLockedError({ orderId: 3 });
  }

  @Get('/typed')
  typed(_input: unknown, ctx?: HandlerContext): string {
    ctx?.find(HTTP_RESPONSE)?.setContentType('text/csv');
    return 'a';
  }
}

describe('[1.16] body writers', () => {
  afterEach(() => {
    httpBodyWriters.$testReset();
  });

  it('[1.16.1] a writer of a route writes the body after @Output, in the call context', async () => {
    const seen: unknown[] = [];
    httpBodyWriters.add((route) =>
      route.owner === PageController
        ? {
            write: (body) => {
              seen.push(body, asl.correlationId);
              if (body === undefined) {
                return { body: '<p>none</p>', contentType: 'text/html; charset=utf-8' };
              }
              return {
                body: `<h1>${(body as PageDto).title}</h1>`,
                contentType: 'text/html; charset=utf-8',
              };
            },
            filters: [
              ({ standard, body }) => ({
                ...standard,
                body: `<p>${body.name}</p>`,
                contentType: 'text/html',
              }),
            ],
          }
        : undefined,
    );
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [PageController] });
    const home = await memory.inject({
      method: 'GET',
      path: '/pages/home',
      headers: { 'correlation-id': 'c-9' },
    });
    expect([home.status, home.body, home.contentType]).toEqual([
      200,
      '<h1>Home</h1>',
      'text/html; charset=utf-8',
    ]);
    expect(seen.slice(0, 2)).toEqual([{ title: 'Home' }, 'c-9']);
    const empty = await memory.inject({ method: 'GET', path: '/pages/empty' });
    expect([empty.status, empty.body]).toEqual([200, '<p>none</p>']);
    const broken = await memory.inject({ method: 'GET', path: '/pages/broken' });
    expect([broken.status, broken.body, broken.contentType]).toEqual([
      409,
      '<p>OrderLockedError</p>',
      'text/html',
    ]);
    const typed = await memory.inject({ method: 'GET', path: '/pages/typed' });
    expect(typed.status).toBe(500);
  });

  it('[1.16.2] a writer that throws answers the error; routes without one stay JSON', async () => {
    httpBodyWriters.add((route) =>
      route.member === 'home'
        ? {
            write: () => {
              throw new OrderLockedError({ orderId: 1 });
            },
          }
        : undefined,
    );
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [PageController] });
    const home = await memory.inject({ method: 'GET', path: '/pages/home' });
    expect(home.status).toBe(409);
    const empty = await memory.inject({ method: 'GET', path: '/pages/empty' });
    expect([empty.status, empty.body]).toEqual([204, undefined]);
  });
});

@Controller({ path: '/feeds' })
class FeedController {
  @Get('/once')
  @EventStream()
  @Output(PageDto)
  once(): Promise<PageDto> {
    return Promise.resolve(Object.assign(new PageDto(), { title: 'once' }));
  }
}

describe('[1.17] event streams', () => {
  it('[1.17.1] an event stream route that does not return an async iterable is a developer error', async () => {
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [FeedController] });
    const reply = await memory.inject({ method: 'GET', path: '/feeds/once' });
    expect(reply.status).toBe(500);
  });
});

class OrderV2Dto {
  @Field('integer') id!: number;
  @Field('text') name!: string;
}

class OrderKeyDto {
  @Path() @Field('integer') key!: number;
}

class RenameDto {
  @Field('text') name!: string;
}

@Controller({ path: '/versioned' })
class VersionedController {
  @Get('/:orderId')
  @Input(OrderIdDto)
  @Output(OrderDto)
  one(input: OrderIdDto): Promise<OrderDto> {
    return Promise.resolve(Object.assign(new OrderDto(), { id: input.orderId, title: 'v1' }));
  }

  @Get('/:key')
  @Version(2)
  @Input(OrderKeyDto)
  @Output(OrderV2Dto)
  oneV2(input: OrderKeyDto): Promise<OrderV2Dto> {
    return Promise.resolve(Object.assign(new OrderV2Dto(), { id: input.key, name: 'v2' }));
  }

  @Post()
  @Version(2)
  @Input(RenameDto)
  @Output(OrderV2Dto)
  create(input: RenameDto): Promise<OrderV2Dto> {
    return Promise.resolve(Object.assign(new OrderV2Dto(), { id: 1, name: input.name }));
  }

  @Get('/feed/all')
  @Version(2)
  async *feed(): AsyncIterable<{ n: number }> {
    yield await Promise.resolve({ n: 1 });
  }
}

describe('[1.18] versions', () => {
  const json = (reply: HttpReply): string => replyPayload(reply)?.contentType ?? '';

  it('[1.18.1] one path in two versions: no version is 1, Accept picks 2; the answer names 2 only', async () => {
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [VersionedController] });
    const plain = await memory.inject({ method: 'GET', path: '/versioned/7' });
    expect([plain.status, plain.body]).toEqual([200, { id: 7, title: 'v1' }]);
    expect(json(plain)).toBe('application/json; charset=utf-8');
    expect(plain.headers['Vary']).toBe('Accept');
    const two = await memory.inject({
      method: 'GET',
      path: '/versioned/7',
      headers: { Accept: 'application/json; version=2, application/json;q=0.5' },
    });
    // The parameters of version 2 are named its own way (`:key`), matched by position.
    expect([two.status, two.body]).toEqual([200, { id: 7, name: 'v2' }]);
    expect(json(two)).toBe('application/json; charset=utf-8; version=2');
    const fallback = await memory.inject({
      method: 'GET',
      path: '/versioned/7',
      headers: { Accept: 'application/json; version=3, application/json;q=0.5' },
    });
    expect(fallback.body).toEqual({ id: 7, title: 'v1' });
  });

  it('[1.18.2] an unknown version is 406 for Accept and 415 for Content-Type, answered as errors', async () => {
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [VersionedController] });
    const unknown = await memory.inject({
      method: 'GET',
      path: '/versioned/7',
      headers: { Accept: 'application/json; version=3' },
    });
    expect([unknown.status, (unknown.body as { name: string }).name]).toEqual([
      406,
      'leyyo.http.UnacceptableVersionError',
    ]);
    expect(json(unknown)).toBe('application/json; charset=utf-8');
    // A route with only version 2 answers 406 to a client that names none.
    const unnamed = await memory.inject({
      method: 'POST',
      path: '/versioned',
      body: { name: 'x' },
      headers: { 'Content-Type': 'application/json' },
    });
    expect(unnamed.status).toBe(406);
    const body = await memory.inject({
      method: 'POST',
      path: '/versioned',
      body: { name: 'x' },
      headers: { 'Content-Type': 'application/json; version=3' },
    });
    expect([body.status, (body.body as { name: string }).name]).toEqual([
      415,
      'leyyo.http.UnsupportedVersionError',
    ]);
    const created = await memory.inject({
      method: 'POST',
      path: '/versioned',
      body: { name: 'x' },
      headers: { 'Content-Type': 'application/json; version=2' },
    });
    expect([created.status, created.body]).toEqual([201, { id: 1, name: 'x' }]);
    expect(json(created)).toBe('application/json; charset=utf-8; version=2');
  });

  it('[1.18.3] a stream names its version; two routes of one version are a duplicate', async () => {
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [VersionedController] });
    const feed = await memory.inject({
      method: 'GET',
      path: '/versioned/feed/all',
      headers: { Accept: 'application/x-ndjson; version=2' },
    });
    expect([feed.status, feed.contentType]).toEqual([
      200,
      'application/x-ndjson; charset=utf-8; version=2',
    ]);
    httpServer.$testReset();
    // Made here: a controller of the module would stop every test that mounts them all.
    @Controller({ path: '/twice' })
    class TwiceController {
      @Get()
      @Version(2)
      a(): Promise<number> {
        return Promise.resolve(1);
      }

      @Get()
      @Version(2)
      b(): Promise<number> {
        return Promise.resolve(2);
      }
    }
    const error = thrown(() => httpServer.mount({ controllers: [TwiceController] }));
    expect([error.code, error.params['version']]).toEqual(['leyyo.http.duplicate-route', 2]);
  });
});

@Controller({ path: '/go' })
class RedirectController {
  @Get('/home')
  @Redirect('/start')
  home(): void {
    return undefined;
  }

  @Post('/orders')
  @Output(OrderDto)
  @Redirect((r: OrderDto) => `/orders/${String(r.id)}`)
  create(): OrderDto {
    return { id: 5, title: 'new' };
  }

  @Get('/maybe/:orderId')
  @Input(OrderIdDto)
  @Output(OrderDto)
  @Redirect((r: OrderDto) => (r.id === 1 ? '/first' : undefined), { status: 308 })
  maybe(input: OrderIdDto): OrderDto {
    return { id: input.orderId, title: 'maybe' };
  }

  @Get('/away')
  @Redirect('https://pay.example.com/start')
  away(): void {
    return undefined;
  }

  @Get('/pay')
  @Redirect('https://pay.example.com/start', { isExternal: true })
  pay(): void {
    return undefined;
  }

  @Get('/sneaky')
  @Redirect('//evil.example.com')
  sneaky(): void {
    return undefined;
  }

  @Post('/inside')
  inside(_input: unknown, ctx?: HandlerContext): { ok: boolean } {
    if (ctx !== undefined) {
      httpRedirect.to(ctx, '/done', { status: 307 });
    }
    return { ok: true };
  }
}

describe('[1.19] redirects', () => {
  function go(): MemoryHttpProvider {
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [RedirectController] });
    return memory;
  }

  it('[1.19.1] @Redirect answers 302 after GET and 303 after POST, with Location and no body', async () => {
    const memory = go();
    const home = await memory.inject({ method: 'GET', path: '/go/home' });
    expect([home.status, home.headers['Location'], home.body]).toEqual([302, '/start', undefined]);
    const created = await memory.inject({ method: 'POST', path: '/go/orders', body: {} });
    expect([created.status, created.headers['Location'], created.body]).toEqual([
      303,
      '/orders/5',
      undefined,
    ]);
  });

  it('[1.19.2] an address from the result; undefined answers as usual; status and httpRedirect.to', async () => {
    const memory = go();
    const first = await memory.inject({ method: 'GET', path: '/go/maybe/1' });
    expect([first.status, first.headers['Location']]).toEqual([308, '/first']);
    const other = await memory.inject({ method: 'GET', path: '/go/maybe/2' });
    expect([other.status, other.headers['Location'], other.body]).toEqual([
      200,
      undefined,
      { id: 2, title: 'maybe' },
    ]);
    const inside = await memory.inject({ method: 'POST', path: '/go/inside', body: {} });
    expect([inside.status, inside.headers['Location'], inside.body]).toEqual([
      307,
      '/done',
      undefined,
    ]);
  });

  it('[1.19.3] another site needs isExternal; a protocol-relative address never goes', async () => {
    const memory = go();
    const away = await memory.inject({ method: 'GET', path: '/go/away' });
    expect([away.status, away.headers['Location']]).toEqual([500, undefined]);
    const pay = await memory.inject({ method: 'GET', path: '/go/pay' });
    expect([pay.status, pay.headers['Location']]).toEqual([302, 'https://pay.example.com/start']);
    const sneaky = await memory.inject({ method: 'GET', path: '/go/sneaky' });
    expect(sneaky.status).toBe(500);
    expect(
      thrown(() => {
        httpRedirect.to({ find: () => undefined } as unknown as HandlerContext, '/x');
      }).code,
    ).toBe('leyyo.http.redirect.no-answer');
  });

  it('[1.19.4] an address with a control character or whitespace never goes', () => {
    const control = { setStatus: () => undefined, setHeader: () => undefined };
    const ctx = {
      find: (key: unknown) => (key === HTTP_RESPONSE ? control : undefined),
    } as unknown as HandlerContext;
    for (const location of [
      '/\t/evil.com',
      '/\n/evil.com',
      '/\r/evil.com',
      '/ /evil.com',
      '\t//evil.com',
      '/\u0000/evil.com',
      '/\u007f/evil.com',
      '/\u00a0/evil.com',
      '/orders/\u2028x',
      ' ',
    ]) {
      expect(
        thrown(() => {
          httpRedirect.to(ctx, location);
        }).code,
        JSON.stringify(location),
      ).toBe('leyyo.http.redirect.invalid-location');
    }
    httpRedirect.to(ctx, '/orders/7?tab=a%20b');
  });
});

describe('[1.20] static files', () => {
  /** The folders of the test, removed after it. */
  const folders: string[] = [];

  afterEach(() => {
    httpStatic.$testReset();
    packageAssets.$testReset();
    for (const folder of folders.splice(0)) {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  /** A folder with the files, under a temporary root; removed after the test. */
  function folderWith(files: Readonly<Record<string, string>>): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-static-'));
    folders.push(dir);
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), text);
    }
    return dir;
  }

  it("[1.20.1] the application's file wins over a package's; another folder; below the context path", async () => {
    const pkg = folderWith({ 'assets/site/logo.svg': '<svg/>', 'assets/site/base.css': 'pkg' });
    packageAssets.add('@acme/theme', pathToFileURL(path.join(pkg, 'guard.js')).href);
    packageAssets.useAppDir(folderWith({ 'site/base.css': 'app' }));
    httpStatic.serve('/assets', { folder: 'site', cacheControl: 'no-cache', hashedNames: false });
    const memory = MemoryHttpProvider.create().http({ contextPath: 'shop' }).attach();
    httpServer.mount({ controllers: [] });
    const css = await memory.inject({ method: 'GET', path: '/shop/assets/base.css' });
    expect([css.status, css.contentType, css.headers['Cache-Control']]).toEqual([
      200,
      'text/css; charset=utf-8',
      'no-cache',
    ]);
    expect(new TextDecoder().decode(css.body as Uint8Array)).toBe('app');
    const logo = await memory.inject({ method: 'GET', path: '/shop/assets/logo.svg' });
    expect([logo.status, logo.contentType]).toEqual([200, 'image/svg+xml']);
    expect((await memory.inject({ method: 'GET', path: '/assets/logo.svg' })).status).toBe(404);
  });

  it('[1.20.2] a wrong path or folder, an overlap and a path under /leyyo/ are developer errors', () => {
    expect(
      thrown(() => {
        httpStatic.serve('static');
      }).code,
    ).toBe('leyyo.http.static.invalid-path');
    expect(
      thrown(() => {
        httpStatic.serve('/static/');
      }).code,
    ).toBe('leyyo.http.static.invalid-path');
    expect(
      thrown(() => {
        httpStatic.serve('/s', { folder: '../src' });
      }).code,
    ).toBe('leyyo.http.static.invalid-folder');
    expect(
      thrown(() => {
        httpStatic.serve('/s', { folder: '/etc' });
      }).code,
    ).toBe('leyyo.http.static.invalid-folder');
    expect(
      thrown(() => {
        httpStatic.serve('/leyyo/files');
      }).code,
    ).toBe('leyyo.http.reserved-path');
    httpStatic.serve('/static');
    expect(
      thrown(() => {
        httpStatic.serve('/static');
      }).code,
    ).toBe('leyyo.http.static.duplicate-path');
    expect(
      thrown(() => {
        httpStatic.serve('/static/img');
      }).code,
    ).toBe('leyyo.http.static.duplicate-path');
  });

  it('[1.20.3] a route of a controller wins over a file of the same path', async () => {
    packageAssets.useAppDir(folderWith({ 'public/1': 'file' }));
    httpStatic.serve('/orders');
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [OrderController] });
    const order = await memory.inject({ method: 'GET', path: '/orders/1' });
    expect(order.body).toMatchObject({ id: 1 });
  });

  it('[1.20.4] a file and its range are read as they are written, never whole into memory', async () => {
    packageAssets.useAppDir(folderWith({ 'public/big.txt': '0123456789'.repeat(1000) }));
    httpStatic.serve('/static');
    const readFile = vi.spyOn(fs.promises, 'readFile');
    try {
      const reply = await httpStatic.answer(
        { method: 'GET', path: '/static/big.txt', headers: { range: 'bytes=10-14' } },
        '',
      );
      expect(reply?.status).toBe(206);
      expect(reply?.body).toBeUndefined();
      expect(reply?.headers['Content-Length']).toBe('5');
      expect(reply?.stream?.format).toBe('bytes');
      const parts: Buffer[] = [];
      for await (const chunk of reply?.stream?.chunks ?? []) {
        parts.push(Buffer.from(chunk));
      }
      expect(Buffer.concat(parts).toString()).toBe('01234');
      expect(readFile).not.toHaveBeenCalled();
    } finally {
      readFile.mockRestore();
    }
  });
});

describe('[1.21] multipart limits', () => {
  /** The bytes and the headers of a multipart form. */
  async function formOf(form: FormData): Promise<[Uint8Array, Record<string, string>]> {
    const request = new Request('http://form.test', { method: 'POST', body: form });
    return [
      new Uint8Array(await request.arrayBuffer()),
      { 'content-type': request.headers.get('content-type') ?? '' },
    ];
  }

  const HEAD =
    '--b\r\nContent-Disposition: form-data; name="f"; filename="a"\r\n' +
    'Content-Type: application/octet-stream\r\n\r\n';
  const MULTIPART = { 'content-type': 'multipart/form-data; boundary=b' };

  it('[1.21.1] fields count: within bodyLimitBytes, with the files within uploadLimitBytes, 1000 parts', async () => {
    const large = new FormData();
    large.append('caption', 'x'.repeat(300));
    await expect(
      readBody(...(await formOf(large)), { bodyLimitBytes: 200, uploadLimitBytes: 10_000 }),
    ).rejects.toBeInstanceOf(BodyTooLargeError);
    const spread = new FormData();
    for (let index = 0; index < 10; index++) {
      spread.append(`f${String(index)}`, 'x'.repeat(30));
    }
    await expect(
      readBody(...(await formOf(spread)), { bodyLimitBytes: 200, uploadLimitBytes: 10_000 }),
    ).rejects.toBeInstanceOf(BodyTooLargeError);
    const mixed = new FormData();
    mixed.append('caption', 'x'.repeat(150));
    mixed.append('file', new Blob(['y'.repeat(900)]), 'a.bin');
    await expect(
      readBody(...(await formOf(mixed)), { bodyLimitBytes: 200, uploadLimitBytes: 1000 }),
    ).rejects.toBeInstanceOf(UploadTooLargeError);
    const many = new FormData();
    for (let index = 0; index < 1001; index++) {
      many.append('f', '');
    }
    await expect(
      readBody(...(await formOf(many)), {
        bodyLimitBytes: 1_000_000,
        uploadLimitBytes: 10_000_000,
      }),
    ).rejects.toBeInstanceOf(TooManyPartsError);
    const fine = new FormData();
    fine.append('caption', 'front');
    expect(
      await readBody(...(await formOf(fine)), { bodyLimitBytes: 200, uploadLimitBytes: 1000 }),
    ).toMatchObject({ body: { caption: 'front' } });
  });

  it('[1.21.2] stops reading an endless form once the limit is passed', async () => {
    const source = { isStopped: false };
    async function* endless(): AsyncIterable<Uint8Array> {
      try {
        yield Buffer.from(HEAD);
        for (;;) {
          await Promise.resolve();
          yield Buffer.alloc(1024, 'x');
        }
      } finally {
        source.isStopped = true;
      }
    }
    await expect(
      readBody(endless(), MULTIPART, { bodyLimitBytes: 200, uploadLimitBytes: 4096 }),
    ).rejects.toBeInstanceOf(UploadTooLargeError);
    await vi.waitFor(
      () => {
        expect(source.isStopped).toBe(true);
      },
      { timeout: 250, interval: 5 },
    );
  });

  it('[1.21.3] a source that fails mid-upload (a client gone) rejects the read', async () => {
    async function* dropped(): AsyncIterable<Uint8Array> {
      yield Buffer.from(HEAD);
      await Promise.resolve();
      throw new Error('aborted');
    }
    await expect(
      readBody(dropped(), MULTIPART, { bodyLimitBytes: 200, uploadLimitBytes: 4096 }),
    ).rejects.toBeInstanceOf(InvalidBodyError);
  });

  it('[1.21.4] a form that ends inside a file, without its closing boundary, rejects the read', async () => {
    const cut = Buffer.from(`${HEAD}${'x'.repeat(100)}`);
    await expect(
      readBody(cut, MULTIPART, { bodyLimitBytes: 200, uploadLimitBytes: 4096 }),
    ).rejects.toBeInstanceOf(InvalidBodyError);
  });
});

describe('[1.22] request targets', () => {
  it('[1.22.1] refuses empty, dot and backslash segments, also percent-encoded; the query is free', () => {
    for (const target of [
      '/a//b',
      '//evil/leyyo/metrics',
      '/a/../leyyo',
      '/a/..',
      '/./a',
      '/a/%2e%2e/leyyo',
      '/a/%2E./leyyo',
      '/a/.%2e/leyyo',
      '/a/%2e/b',
      '/a\\..\\leyyo',
      'http://host/a/../leyyo',
      'http://host//leyyo',
    ]) {
      expect(() => {
        requestTarget.check(target);
      }, target).toThrow(InvalidPathError);
    }
    for (const target of [
      '/',
      '/orders/7',
      '/orders/7?next=/a/../b//c',
      '/files/a..b/.env',
      '/static/..%2Fsecret.txt',
      'http://host:8040/orders/7',
      '*',
      'http://[x/a',
    ]) {
      expect(() => {
        requestTarget.check(target);
      }, target).not.toThrow();
    }
  });

  it('[1.22.2] a function platform refuses such a path before its routes', async () => {
    const memory = server();
    const reply = await memory.inject({ method: 'GET', path: '/orders-api//orders/2' });
    expect(reply.status).toBe(400);
    expect(reply.body).toMatchObject({ name: 'leyyo.http.InvalidPathError' });
    const dotted = await memory.inject({ method: 'GET', path: '/orders-api/x/%2e%2e/orders/2' });
    expect(dotted.status).toBe(400);
    expect((await memory.inject({ method: 'GET', path: '/orders-api/orders/2' })).status).toBe(200);
  });
});

describe('[1.23] form fields', () => {
  it('[1.23.1] a field named after a member of Object.prototype stays an own field', async () => {
    const form = parseForm('__proto__=a&__proto__=b&toString=x&constructor=y&title=t');
    expect(Object.getPrototypeOf(form)).toBe(Object.prototype);
    expect(Object.hasOwn(form, '__proto__')).toBe(true);
    expect(Object.getOwnPropertyDescriptor(form, '__proto__')?.value).toEqual(['a', 'b']);
    expect(Object.getOwnPropertyDescriptor(form, 'toString')?.value).toBe('x');
    expect(Object.getOwnPropertyDescriptor(form, 'constructor')?.value).toBe('y');
    expect(form['title']).toBe('t');
    const read = await readBody(
      Buffer.from('__proto__=a&__proto__=b'),
      { 'content-type': 'application/x-www-form-urlencoded' },
      { bodyLimitBytes: 200, uploadLimitBytes: 1000 },
    );
    expect(Object.getPrototypeOf(read.body)).toBe(Object.prototype);
    const request = new Request('http://form.test', {
      method: 'POST',
      body: (() => {
        const multi = new FormData();
        multi.append('__proto__', 'a');
        multi.append('__proto__', 'b');
        multi.append('toString', 'x');
        return multi;
      })(),
    });
    const multipart = await readBody(
      new Uint8Array(await request.arrayBuffer()),
      { 'content-type': request.headers.get('content-type') ?? '' },
      { bodyLimitBytes: 200, uploadLimitBytes: 1000 },
    );
    const body = multipart.body as Record<string, unknown>;
    expect(Object.getPrototypeOf(body)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(body, '__proto__')?.value).toEqual(['a', 'b']);
    expect(Object.getOwnPropertyDescriptor(body, 'toString')?.value).toBe('x');
  });

  it('[1.23.2] MultipartForm counts fields and files against their limits', () => {
    const form = new MultipartForm({ bodyLimitBytes: 20, uploadLimitBytes: 50 });
    form.addField('a', 'x', 'x');
    form.addField('__proto__', 'y', 'y');
    expect(Object.getPrototypeOf(form.fields)).toBe(Object.prototype);
    expect(() => {
      form.addField('b', 'x'.repeat(30), 'x'.repeat(30));
    }).toThrow(BodyTooLargeError);
    const files = new MultipartForm({ bodyLimitBytes: 20, uploadLimitBytes: 50 });
    files.countFile('f', 40);
    expect(() => {
      files.countFile('f', 20);
    }).toThrow(UploadTooLargeError);
    expect(() => {
      new MultipartForm({ bodyLimitBytes: 20, uploadLimitBytes: 50 }).addField('a', '', '', true);
    }).toThrow(BodyTooLargeError);
  });
});

describe('[1.24] gRPC bodies', () => {
  it('[1.24.1] gRPC and gRPC-Web bodies stay bytes, JSON-framed ones too', async () => {
    const framed = new Uint8Array([0, 0, 0, 0, 2, 123, 125]);
    for (const type of [
      'application/grpc-web+json',
      'application/grpc+json',
      'application/grpc-web-text',
      'Application/GRPC-Web+JSON',
    ]) {
      const read = await readBody(
        framed,
        { 'content-type': type },
        {
          bodyLimitBytes: 200,
          uploadLimitBytes: 1000,
        },
      );
      expect(read.body, type).toBeInstanceOf(Uint8Array);
    }
    const json = await readBody(
      Buffer.from('{"a":1}'),
      { 'content-type': 'Application/JSON' },
      {
        bodyLimitBytes: 200,
        uploadLimitBytes: 1000,
      },
    );
    expect(json.body).toEqual({ a: 1 });
  });
});

describe('[1.25] streams written to a writable', () => {
  it('[1.25.1] a target gone before the first chunk stops the stream and closes its chunks', async () => {
    const target = new Writable({
      write(_chunk, _encoding, done) {
        done();
      },
    });
    target.destroy();
    const stop = vi.fn();
    const closed = { isClosed: false };
    const chunks: AsyncIterable<string> = {
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.resolve({ done: false, value: 'x' }),
        return: () => {
          closed.isClosed = true;
          return Promise.resolve({ done: true, value: undefined });
        },
      }),
    };
    pipeStream({ format: 'ndjson', contentType: 'application/x-ndjson', chunks, stop }, target);
    expect(stop).toHaveBeenCalledOnce();
    const isClosed = (): boolean => closed.isClosed;
    await vi.waitFor(() => {
      expect(isClosed()).toBe(true);
    });
  });
});
