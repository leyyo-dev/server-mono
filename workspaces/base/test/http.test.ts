import fs from 'node:fs';
import { finished } from 'node:stream/promises';
import { Readable, Writable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  BaseError,
  asl,
  logger,
  fieldGuard,
  callHandler,
  CALL_REQUEST,
  callLanguage,
  config,
  ConflictError,
  Container,
  correlation,
  defineAslRules,
  DeveloperError,
  developerWarnings,
  ErrorDef,
  errorI18n,
  Field,
  Input,
  Integer,
  Injectable,
  OnServe,
  languagePolicy,
  type ErrorI18nSource,
  MultipleError,
  Output,
  packageAssets,
  provider,
  stereotypes,
  type HandlerContext,
  Fqn,
  getFqn,
  Timeout,
  errorHeaders,
  NoInput,
  UnauthorizedError,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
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
  Patch,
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
  BODY_LINGER_MS,
  BodyTooLargeError,
  bufferReply,
  byteStream,
  Controller,
  Download,
  errorReply,
  faasCall,
  HTTP_REQUEST,
  HTTP_RESPONSE,
  httpCall,
  compareRoutePaths,
  HttpRouter,
  httpServer,
  HttpServerHost,
  HttpFunctionProvider,
  HttpServerSetup,
  type HttpServerSetupOptions,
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
  readBody,
  requestTarget,
  replyFinisher,
  replyPayload,
  MULTIPART_FILES_LIMIT,
  TooManyFilesError,
  TooManyPartsError,
  UnexpectedUploadError,
  UPLOAD_FILE_PREFIX,
  UploadTooLargeError,
  type HttpProviderRoute,
  type HttpReply,
  originCheck,
  RouteNotFoundError,
} from '@leyyo/server';
import { guardStall, pipeStream } from '@leyyo/server/node';
import { OrderIdDto, memoryServer } from './fixtures.ts';

@ErrorDef({ message: 'Order {{orderId}} is locked' })
class OrderLockedError extends ConflictError {}

class OrderDto {
  @Field('leyyo.core.Integer')
  id!: number;
  @Field('leyyo.core.PlainText')
  title!: string;
}

class NewOrderDto {
  @Field('leyyo.core.PlainText')
  title!: string;
  @Header('Accept-Language')
  @Field('leyyo.core.PlainText | undefined')
  language?: string;
}

class OrderQuery extends PageQuery {
  @Field('leyyo.core.PlainText | undefined')
  title?: string;
}

class AvatarDto {
  @Path()
  @Field('leyyo.core.Integer')
  orderId!: number;
  @Body()
  @Field('leyyo.core.PlainText')
  caption!: string;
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
  @Output('undefined')
  remove(input: OrderIdDto): Promise<void> {
    return contract(input);
  }

  @Post('/:orderId/avatar')
  @Input(AvatarDto)
  @Status(202)
  @Output('unknown')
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

// leyyo-sample-start: server#2
export class RentalDto {
  @Body()
  @Field('leyyo.core.PlainText')
  modelId!: string;
  @Body()
  @Field('number')
  @Integer({ min: 18 })
  riderAge!: number;
}
// leyyo-sample-end

/** Starts the rentals of Velo; keeps what it was given (site card schema-checks-nothing). */
class RentalService {
  readonly started: RentalDto[] = [];

  start(rental: RentalDto): RentalDto {
    this.started.push(rental);
    return rental;
  }
}

const rentalService = new RentalService();

@Controller({ path: '/rentals' })
class RentalController {
  private readonly rentals = rentalService;

  @Post()
  @Input(RentalDto)
  @Output(RentalDto)
  create(rental: RentalDto): RentalDto {
    return this.rentals.start(rental);
  }
}

/** A Velo ride report that takes `delayMs` to build (site card time-limits). */
class RideReportService {
  delayMs = 0;

  build(): Promise<{ rides: number }> {
    return new Promise((resolve) => {
      setTimeout(() => {
        resolve({ rides: 42 });
      }, this.delayMs);
    });
  }
}

const reportService = new RideReportService();

// leyyo-sample-start: server#3
@Controller({ path: '/reports' })
export class ReportController {
  @Get()
  @Timeout(3_000)
  @Output('unknown')
  report(): Promise<{ rides: number }> {
    return reportService.build();
  }
}
// leyyo-sample-end

const file = (size: number, type: string): HttpFile => new File(['x'.repeat(size)], 'a', { type });

const server = (): MemoryHttpProvider => memoryServer([OrderController]);

afterEach(() => {
  errorI18n.$testReset();
  callLanguage.$testReset();
  languagePolicy.$testReset();
  correlation.$testReset();
  config.$testReset();
  httpServer.$testReset();
  provider.$testClear('http-server');
});

/** The developer error `fn` throws. */
const thrown = (fn: () => unknown): DeveloperError => testTool.errorOf(fn) as DeveloperError;

/** The keys of the developer warnings from now on, until the test ends. */
const warnedKeys = (): (() => string[]) => {
  const warned = vi.spyOn(developerWarnings, 'warn');
  onTestFinished(() => {
    warned.mockRestore();
  });
  return () =>
    warned.mock.calls.map((c) => c[0]).filter((k) => k !== 'leyyo.server.route.unsecured');
};

describe('contract', () => {
  test('[server-t146] routes carry the base path, method, parameters, status, errors and types', () => {
    const routes = routesOf(OrderApi);
    testMatch.same(
      routes.map((r) => `${r.method} ${r.path}`),
      [
        'GET /orders/:orderId',
        'GET /orders',
        'POST /orders',
        'DELETE /orders/:orderId',
        'POST /orders/:orderId/avatar',
      ],
    );
    testMatch.like(routes[0], { params: ['orderId'], throws: [OrderLockedError] });
    assert.equal(routes[0]?.inputClass, OrderIdDto);
    assert.equal(routes[4]?.status, 202);
    // A controller inherits the routes of its contract.
    assert.equal(routesOf(OrderController).length, 5);
  });

  test('[server-t148] a list sends only the paging it is given; an unpaged list sends an empty pagination', () => {
    const json = (list: HttpList<number>): unknown => JSON.parse(JSON.stringify(list));
    testMatch.same(json(HttpList.of([1, 2])), { items: [1, 2], pagination: {} });
    testMatch.same(json(HttpList.of([1], { limit: 5, more: true })), {
      items: [1],
      pagination: { limit: 5, more: true },
    });
    testMatch.like(HttpList.of([], { limit: 5, offset: 0, total: 0 }), {
      items: [],
      pagination: { limit: 5, offset: 0, total: 0 },
    });
  });

  test('[server-t149] the list types have stable names', () => {
    assert.equal(getFqn(HttpList), 'leyyo.http.HttpList');
    assert.equal(getFqn(HttpPagination), 'leyyo.http.HttpPagination');
  });
});

describe('server', () => {
  test('[server-t150] reads the path, the query and the body; statuses follow the method', async () => {
    const memory = server();
    testMatch.same(httpServer.routes[0], { method: 'GET', path: '/orders-api/orders/:orderId' });
    testMatch.like(await memory.inject({ method: 'GET', path: '/orders-api/orders/2' }), {
      status: 200,
      body: { id: 2, title: 'order 2' },
    });
    testMatch.like(
      await memory.inject({ method: 'POST', path: '/orders-api/orders', body: { title: 'new' } }),
      { status: 201, body: { id: 31, title: 'new' } },
    );
    testMatch.like(await memory.inject({ method: 'DELETE', path: '/orders-api/orders/2' }), {
      status: 204,
      body: undefined,
    });
  });

  test('[server-t151] headers come in by their source and go out from the handler; the correlation id is kept', async () => {
    const memory = server();
    const reply = await memory.inject({
      method: 'POST',
      path: '/orders-api/orders',
      headers: { 'Accept-Language': 'tr', 'Correlation-Id': 'abc-123' },
      body: { title: 'yeni' },
    });
    testMatch.like(reply.headers, { 'Content-Language': 'tr', 'Correlation-Id': 'abc-123' });
  });

  test('[server-t152] a list is the items and pagination envelope; paging is corrected, never refused', async () => {
    const memory = server();
    const reply = await memory.inject({
      method: 'GET',
      path: '/orders-api/orders?limit=500&offset=25',
    });
    assert.equal(reply.status, 200);
    testMatch.like(reply.body, { pagination: { limit: 100, offset: 25, total: 30 } });
    assert.equal((reply.body as { items: unknown[] }).items.length, 5);
    assert.equal(reply.headers['Total-Count'], undefined);
    assert.equal(reply.headers['Result-Offset'], undefined);
    const first = await memory.inject({
      method: 'GET',
      path: '/orders-api/orders?title=order%203',
    });
    testMatch.same(first.body, {
      items: [{ id: 3, title: 'order 3' }],
      pagination: { limit: 20, offset: 0, total: 1 },
    });
  });

  test('[server-t153] errors answer with their status and public body', async () => {
    const memory = server();
    testMatch.like(await memory.inject({ method: 'GET', path: '/orders-api/orders/13' }), {
      status: 409,
      body: { name: 'OrderLockedError' },
    });
    assert.equal(
      (await memory.inject({ method: 'GET', path: '/orders-api/orders/x' })).status,
      422,
    );
    testMatch.like(await memory.inject({ method: 'GET', path: '/orders-api/nothing' }), {
      status: 404,
      body: { name: 'leyyo.http.RouteNotFoundError' },
    });
  });

  test('[server-t154] uploads are checked for size and media type', async () => {
    const memory = server();
    const send = (image: HttpFile) =>
      memory.inject({
        method: 'POST',
        path: '/orders-api/orders/1/avatar',
        body: { caption: 'front' },
        files: { image: [image] },
      });
    testMatch.like(await send(file(4, 'image/png')), { status: 202, body: { size: 4 } });
    assert.equal((await send(file(40, 'image/png'))).status, 413);
    assert.equal((await send(file(4, 'text/plain'))).status, 422);
  });

  test('[server-t155] the lifecycle mounts the routes and starts the server when the application is ready', async () => {
    const memory = MemoryHttpProvider.create().attach();
    const closed = vi.spyOn(memory, 'close');
    const lifecycle = testTool.lifecycle([HttpServerHost, OrderController]);
    await lifecycle.start();
    try {
      assert.ok(httpServer.routes.length > 0);
      assert.equal((await memory.inject({ method: 'GET', path: '/orders/1' })).status, 200);
    } finally {
      await lifecycle.stop();
    }
    assert.equal(closed.mock.calls.length, 1);
  });

  test('[server-t501] a failed serve hook closes the HTTP provider during startup rollback', async () => {
    const memory = MemoryHttpProvider.create().attach();
    const closed = vi.spyOn(memory, 'close');
    const listened = vi.spyOn(memory, 'listen');

    @Injectable()
    class BrokenServe {
      @OnServe({ after: [HttpServerHost] })
      serve(): void {
        assert.equal(listened.mock.calls.length, 1);
        throw new Error('injected serve failure');
      }
    }

    const lifecycle = testTool.lifecycle([HttpServerHost, OrderController, BrokenServe]);
    await assert.rejects(lifecycle.start());
    assert.equal(lifecycle.state, 'failed');
    assert.equal(listened.mock.calls.length, 1);
    assert.equal(closed.mock.calls.length, 1);
  });

  test('[server-t333] the lifecycle mounts only the controllers of its application, from its container', async () => {
    const memory = MemoryHttpProvider.create().attach();
    const lifecycle = testTool.lifecycle([HttpServerHost, OrderController]);
    onTestFinished(async () => {
      await lifecycle.stop();
    });
    await lifecycle.start();
    // The other controllers of this file are defined in the process but not in the application.
    assert.equal((await memory.inject({ method: 'GET', path: '/orders/1' })).status, 200);
    assert.equal((await memory.inject({ method: 'GET', path: '/rentals' })).status, 404);
    assert.ok(httpServer.routes.every((r) => r.path.startsWith('/orders')));
  });

  test('[server-t423] mount without controllers takes those of the container, not every controller of the process', async () => {
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ container: new Container({ classes: [OrderController] }) });
    assert.equal((await memory.inject({ method: 'GET', path: '/orders/1' })).status, 200);
    assert.equal((await memory.inject({ method: 'GET', path: '/rentals' })).status, 404);
    assert.ok(httpServer.routes.every((r) => r.path.startsWith('/orders')));
  });

  test('[server-t156] no server stops the start; a route twice and an unknown path parameter are warned of and closed', async () => {
    assert.equal(
      thrown(() => httpServer.mount({ controllers: [OrderController] })).code,
      'leyyo.http.no-server',
    );
    const warned = warnedKeys();
    const memory = MemoryHttpProvider.create().attach();
    @Controller()
    class Twice extends OrderApi {}
    class BadPathDto {
      @Path()
      @Field('leyyo.core.Integer')
      id!: number;
    }
    @Controller({ path: '/bad' })
    class Bad {
      @Get('/:other')
      @Input(BadPathDto)
      @Output('string')
      one(): string {
        return 'x';
      }
    }
    httpServer.mount({ controllers: [OrderController, Twice, Bad] });
    assert.ok(warned().includes('leyyo.server.route.duplicate'));
    assert.ok(warned().includes('leyyo.server.route.param.unknown'));
    // The first of the two answers; the other routes run.
    testMatch.like(await memory.inject({ method: 'GET', path: '/orders/2' }), {
      status: 200,
      body: { id: 2 },
    });
    // A developer error is a hidden 5xx; the warning at start and the log explain it.
    testMatch.like(await memory.inject({ method: 'GET', path: '/bad/1' }), {
      status: 500,
      body: { name: 'leyyo.core.InternalError' },
    });
  });

  test('[server-t157] a DTO with @Input is checked with nothing registered: 422 at the field, extra fields dropped (site card schema-checks-nothing)', async () => {
    const memory = memoryServer([RentalController]);
    const young = await memory.inject({
      method: 'POST',
      path: '/orders-api/rentals',
      body: { modelId: 'corvelli-rondine', riderAge: 16 },
    });
    testMatch.like(young, {
      status: 422,
      body: {
        name: 'leyyo.core.ValidationError',
        items: [{ params: { path: '$.riderAge', rule: 'leyyo.core.Integer' } }],
      },
    });
    const adult = await memory.inject({
      method: 'POST',
      path: '/orders-api/rentals',
      body: { modelId: 'corvelli-rondine', riderAge: 30, isAdmin: true },
    });
    testMatch.like(adult, { status: 201 });
    testMatch.same(adult.body, { modelId: 'corvelli-rondine', riderAge: 30 });
    testMatch.same(rentalService.started.at(-1), { modelId: 'corvelli-rondine', riderAge: 30 });
  });

  test('[server-t158] @Timeout answers 504 when the handler runs over its limit, 200 within it (site card time-limits)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const memory = memoryServer([ReportController]);
    reportService.delayMs = 5_000;
    const slow = memory.inject({ method: 'GET', path: '/orders-api/reports' });
    await vi.advanceTimersByTimeAsync(3_000);
    // A 5xx keeps its message hidden; the log names the HandlerTimeoutError.
    testMatch.like(await slow, { status: 504 });
    reportService.delayMs = 2_000;
    const quick = memory.inject({ method: 'GET', path: '/orders-api/reports' });
    await vi.advanceTimersByTimeAsync(2_000);
    testMatch.like(await quick, { status: 200, body: { rides: 42 } });
  });
});

describe('router', () => {
  const route = (path: string): HttpProviderRoute => ({
    method: 'GET',
    path,
    handle: () => Promise.reject(new DeveloperError('test.not-called', 'not called')),
  });

  test('[server-t159] caches matches and misses per router; a new route drops the cache', () => {
    const router = new HttpRouter();
    const orders = route('/orders/:orderId');
    router.add(orders);
    const first = router.match('GET', '/orders/7');
    testMatch.like(first, { route: orders, params: { orderId: '7' } });
    assert.equal(router.match('GET', '/orders/7'), first);
    assert.equal(router.match('GET', '/users'), undefined);
    assert.equal(new HttpRouter().match('GET', '/orders/7'), undefined);
    const users = route('/users');
    router.add(users);
    assert.equal(router.match('GET', '/users')?.route, users);
  });

  test('[server-t656] a fixed part, a parameter with a pattern, a parameter and a wildcard are tried in that order', () => {
    const router = new HttpRouter();
    // Added least specific first: the order of the paths decides, never the order of the adds.
    for (const path of ['/docs/*rest', '/docs/:name', '/docs/:id(\\d+)', '/docs/all']) {
      router.add(route(path));
    }
    const pathOf = (path: string): string | undefined => router.match('GET', path)?.route.path;
    assert.equal(pathOf('/docs/all'), '/docs/all');
    assert.equal(pathOf('/docs/42'), '/docs/:id(\\d+)');
    assert.equal(pathOf('/docs/42x'), '/docs/:name');
    assert.equal(pathOf('/docs/a/b'), '/docs/*rest');
    assert.equal(pathOf('/docs'), undefined);
    assert.equal(pathOf('/docs/'), undefined);
    testMatch.same(router.match('GET', '/docs/a/b%2Fc/d/')?.params, { rest: 'a/b/c/d' });
    testMatch.same(router.match('GET', '/docs/42')?.params, { id: '42' });
    // The pattern is run on the decoded value: %34%32 is 42.
    assert.equal(pathOf('/docs/%34%32'), '/docs/:id(\\d+)');
    testMatch.same(router.methodsOf('/docs/a/b'), ['GET']);
  });

  test('[server-t657] a case-insensitive route with a pattern and a wildcard keeps the case of what they take', () => {
    const router = new HttpRouter();
    router.add({ ...route('/Docs/:id(\\d+)/Files/*path'), isCaseInsensitive: true });
    testMatch.same(router.match('GET', '/docs/7/FILES/A/b.TXT')?.params, {
      id: '7',
      path: 'A/b.TXT',
    });
    assert.equal(router.match('GET', '/docs/x/files/a'), undefined);
    assert.equal(router.casedPath('GET', '/docs/7/FILES/A/b.TXT'), '/Docs/7/Files/A/b.TXT');
  });

  test('[server-t480] a fixed part wins over a parameter when paths of other lengths sit between them', () => {
    const router = new HttpRouter();
    for (const path of [
      '/bikes',
      '/bikes/:id',
      '/bikes',
      '/bikes/:id',
      '/bikes/:id',
      '/bikes/count',
    ]) {
      router.add(route(path));
    }
    assert.equal(router.match('GET', '/bikes/count')?.route.path, '/bikes/count');
    testMatch.same(router.match('GET', '/bikes/7')?.params, { id: '7' });
    assert.equal(router.match('GET', '/bikes')?.route.path, '/bikes');
  });

  test('[server-t550] routes added in any order match as a stable sort by specificity orders them', () => {
    const paths: string[] = [];
    for (let index = 0; index < 60; index++) {
      paths.push(
        `/r${String(index % 7)}`,
        `/r${String(index % 7)}/:id`,
        `/r${String(index % 5)}/count`,
      );
      paths.push(
        `/r${String(index % 3)}/:id/parts/:partId`,
        `/:any/fixed`,
        `/r${String(index % 7)}/:id`,
      );
    }
    const added = paths.map((path) => route(path));
    const router = new HttpRouter();
    for (const each of added) {
      router.add(each);
    }
    const sorted = [...added].sort((x, y) => compareRoutePaths(x.path, y.path));
    for (const request of ['/r1', '/r1/7', '/r2/count', '/r0/9/parts/3', '/r4/fixed', '/r6/x']) {
      const expected = sorted.find((r) =>
        new RegExp(`^${r.path.replaceAll(/:[^/]+/g, '[^/]+')}/?$`).test(request),
      );
      assert.equal(router.match('GET', request)?.route, expected, request);
    }
  });

  test('[server-t639] the route index finds what a scan of the patterns finds: trailing slashes, empty parts, parameters next to fixed parts, ids past the cache (server-532)', () => {
    const paths = [
      '/',
      '/bikes',
      '/bikes/:id',
      '/bikes/count',
      '/bikes/:id/parts',
      '/bikes/:id/parts/:partId',
      '/:area/fixed',
      '/:area/:id',
      '/files/:name.json',
      '/a.b/c',
    ];
    const added = paths.map((path) => route(path));
    const router = new HttpRouter();
    for (const each of added) {
      router.add(each);
    }
    const sorted = [...added].sort((x, y) => compareRoutePaths(x.path, y.path));
    const scan = (request: string): HttpProviderRoute | undefined =>
      sorted.find((r) =>
        new RegExp(
          `^${r.path
            .split('/')
            .map((part) =>
              part.startsWith(':') ? '[^/]+' : part.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&'),
            )
            .join('/')}/?$`,
        ).test(request),
      );
    const requests = [
      '/',
      '',
      '//',
      '/bikes',
      '/bikes/',
      '/bikes//',
      '/bikes/count',
      '/bikes/count/',
      '/bikes/7/parts',
      '/bikes/7/parts/',
      '/bikes//parts',
      '/bikes/7/parts/3',
      '/bikes/7/parts/3/',
      '/bikes/7/parts/3/x',
      '/x/fixed',
      '/x/y',
      '/x/y/',
      '/x',
      '/files/report.json',
      '/files/report.json/',
      '/a.b/c',
      '/aXb/c',
      '/BIKES',
    ];
    for (let id = 0; id < 1_200; id++) {
      requests.push(`/bikes/${String(id)}`);
    }
    for (const request of requests) {
      assert.equal(router.match('GET', request)?.route, scan(request), request);
    }
    testMatch.same(router.match('GET', '/bikes/1199/parts/9/')?.params, {
      id: '1199',
      partId: '9',
    });
    assert.equal(router.match('POST', '/bikes'), undefined);
  });

  test('[server-t640] the index keeps case-insensitive routes, the HEAD fallback and the methods apart (server-532)', () => {
    const router = new HttpRouter();
    router.add({ ...route('/Orders/All/:id'), isCaseInsensitive: true });
    router.add(route('/orders/:id'));
    router.add({ ...route('/items'), method: 'POST' });
    testMatch.same(router.match('GET', '/ORDERS/all/Ab')?.params, { id: 'Ab' });
    assert.equal(router.match('GET', '/ORDERS/all/Ab')?.route.path, '/Orders/All/:id');
    assert.equal(router.match('GET', '/orders/7')?.route.path, '/orders/:id');
    assert.equal(router.match('GET', '/Orders/7'), undefined);
    assert.equal(router.match('HEAD', '/orders/7')?.route.path, '/orders/:id');
    assert.equal(router.match('GET', '/items'), undefined);
    assert.equal(router.match('POST', '/items')?.route.path, '/items');
    router.add(route('/items'));
    assert.equal(router.match('GET', '/items')?.route.method, 'GET');
  });

  test('[server-t160] a path parameter that is not valid percent-encoding is a 400, not a URIError', () => {
    const router = new HttpRouter();
    router.add(route('/items/:itemId'));
    testMatch.same(router.match('GET', '/items/%C3%A7')?.params, { itemId: 'ç' });
    assert.throws(() => router.match('GET', '/items/%E0%A4%A'), InvalidPathError);
  });

  test('[server-t161] every caller gets its own copy of a cached query', () => {
    const first = parseQuery('?tag=a&tag=b&q=x');
    testMatch.same(first, { tag: ['a', 'b'], q: 'x' });
    first['q'] = 'changed';
    testMatch.same(parseQuery('?tag=a&tag=b&q=x'), { tag: ['a', 'b'], q: 'x' });
  });

  test('[server-t162] keys of the prototype are plain own keys of the query', () => {
    const query = parseQuery('?constructor=1&toString=a&toString=b&__proto__=x');
    assert.equal(Object.getPrototypeOf(query), Object.prototype);
    assert.equal(query.constructor, '1');
    testMatch.same(Object.getOwnPropertyDescriptor(query, 'toString')?.value, ['a', 'b']);
    assert.ok(Object.hasOwn(query, '__proto__'));
    assert.equal(Object.getOwnPropertyDescriptor(query, '__proto__')?.value, 'x');
  });
});

describe('dispatch', () => {
  test('[server-t163] answers a request through the mounted routes without a network; 404 without a route', async () => {
    server();
    const reply = await httpServer.dispatch({
      method: 'GET',
      path: '/orders-api/orders/2',
      query: {},
      headers: { 'correlation-id': 'bulk-1' },
      body: undefined,
      files: {},
    });
    testMatch.like(reply, { status: 200, body: { id: 2, title: 'order 2' } });
    assert.equal(reply.headers['Correlation-Id'], 'bulk-1');
    const missing = await httpServer.dispatch({
      method: 'GET',
      path: '/orders-api/nothing',
      query: {},
      headers: {},
      body: undefined,
      files: {},
    });
    assert.equal(missing.status, 404);
    testMatch.like(missing.body, { name: 'leyyo.http.RouteNotFoundError' });
  });

  test('[server-t717] a path without a route makes an error without frames, which would only show the server itself', () => {
    const missing = new RouteNotFoundError({ method: 'GET', path: '/orders-api/nothing' });
    assert.equal(missing.stack, 'RouteNotFoundError: No route for GET /orders-api/nothing');
  });

  test('[server-t164] answers a route added with addRoute, through the provider and dispatch alike', async () => {
    const memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    httpServer.addRoute({
      method: 'POST',
      path: '/orders-api/graphql',
      handle: () => Promise.resolve({ status: 200, headers: {}, body: { data: 'ok' } }),
    });
    httpServer.mount({ controllers: [OrderController] });
    testMatch.same(
      httpServer.routes,
      testMatch.someOf([{ method: 'POST', path: '/orders-api/graphql' }]),
    );
    testMatch.same((await memory.inject({ method: 'POST', path: '/orders-api/graphql' })).body, {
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
    testMatch.same(reply.body, { data: 'ok' });
  });

  test('[server-t165] refuses an added route without a server; one added twice is warned of and not added', async () => {
    const route = {
      method: 'POST' as const,
      path: '/graphql',
      handle: () => Promise.resolve({ status: 200, headers: {}, body: undefined }),
    };
    assert.equal(
      thrown(() => {
        httpServer.addRoute(route);
      }).code,
      'leyyo.http.no-server',
    );
    const memory = MemoryHttpProvider.create().attach();
    const warned = warnedKeys();
    httpServer.addRoute(route);
    httpServer.addRoute({
      ...route,
      path: '/graphql/',
      handle: () => Promise.resolve({ status: 418, headers: {}, body: undefined }),
    });
    testMatch.same(warned(), ['leyyo.server.route.duplicate']);
    assert.equal((await memory.inject({ method: 'POST', path: '/graphql' })).status, 200);
    assert.equal(httpServer.routes.length, 1);
  });

  test('[server-t166] a path parameter that is not valid percent-encoding answers 400, never throws', async () => {
    server();
    const reply = await httpServer.dispatch({
      method: 'GET',
      path: '/orders-api/orders/%E0%A4%A',
      query: {},
      headers: {},
      body: undefined,
      files: {},
    });
    assert.equal(reply.status, 400);
    testMatch.like(reply.body, { name: 'leyyo.http.InvalidPathError' });
  });
});

describe('correlation header', () => {
  test('[server-t167] a renamed header is read and written under its name; the default one is not read', async () => {
    correlation.configure({ header: 'Request-Id' });
    const memory = server();
    const reply = await memory.inject({
      method: 'GET',
      path: '/orders-api/orders/2',
      headers: { 'request-id': 'req-9' },
    });
    assert.equal(reply.headers['Request-Id'], 'req-9');
    assert.equal(reply.headers['Correlation-Id'], undefined);
    const other = await memory.inject({
      method: 'GET',
      path: '/orders-api/orders/2',
      headers: { 'Correlation-Id': 'abc-123' },
    });
    assert.notEqual(other.headers['Request-Id'], 'abc-123');
  });

  test('[server-t168] CORRELATION=off reads nothing and writes no header; error bodies still carry the id', async () => {
    const env: Record<string, string> = { CORRELATION: 'off' };
    config.load({ sources: [testTool.source(env)] });
    const memory = server();
    const reply = await memory.inject({
      method: 'GET',
      path: '/orders-api/orders/13',
      headers: { 'Correlation-Id': 'abc-123' },
    });
    assert.equal(reply.status, 409);
    assert.equal(reply.headers['Correlation-Id'], undefined);
    const body = reply.body as { correlation?: unknown };
    assert.equal(typeof body.correlation, 'string');
    assert.notEqual(body.correlation, 'abc-123');
  });
});

describe('middleware options', () => {
  test('[server-t169] url-encoded bodies are fields like a query; repeated fields are lists', async () => {
    const read = await readBody(
      new TextEncoder().encode('tag=a&tag=b&title=x+y&empty='),
      { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' },
      { bodyLimitBytes: 100, uploadLimitBytes: 100 },
    );
    testMatch.same(read.body, { tag: ['a', 'b'], title: 'x y', empty: '' });
  });

  test('[server-t170] CORS credentials with any origin stop the start', () => {
    const setup = MemoryHttpProvider.create().http({ cors: { origins: '*', credentials: true } });
    assert.equal(thrown(() => setup.attach()).code, 'leyyo.http.cors-credentials-any-origin');
  });

  test("[server-t171] helmet's options pass through; the handler's own headers win", async () => {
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
    testMatch.like(reply.headers, {
      'X-Frame-Options': 'DENY',
      'Access-Control-Allow-Origin': 'https://app.example.com',
      'Content-Language': 'tr',
    });
    assert.equal(reply.headers['Strict-Transport-Security'], undefined);
    assert.equal(reply.headers['Access-Control-Allow-Credentials'], undefined);
  });
});

class LangDto {
  @Path()
  @Field('leyyo.core.PlainText')
  lang!: string;
  @Query()
  @Field('boolean | undefined')
  multi?: boolean;
}

/** Sets the call's language as a caller middleware would, then fails. */
@Controller({ path: '/lang' })
class LangController {
  @Get('/:lang')
  @Input(LangDto)
  @Output('undefined')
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

const TRANSLATIONS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  tr: {
    OrderLockedError: 'Sipariş {{orderId}} kilitli',
    MultipleError: 'Birden çok hata',
    'leyyo.http.RouteNotFoundError': '{{method}} {{path}} için yol yok',
  },
};
const TEXTS: ErrorI18nSource = { text: (key, locale) => TRANSLATIONS[locale]?.[key] };

function langServer(): MemoryHttpProvider {
  const memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
  httpServer.mount({ controllers: [LangController] });
  return memory;
}

describe('error texts', () => {
  test("[server-t172] an error answers in the call's language, with Content-Language", async () => {
    errorI18n.use(TEXTS);
    const memory = langServer();
    const reply = await memory.inject({ method: 'GET', path: '/orders-api/lang/tr-TR' });
    assert.equal(reply.status, 409);
    assert.equal(reply.headers['Content-Language'], 'tr');
    testMatch.like(reply.body, {
      name: 'OrderLockedError',
      message: 'Sipariş 5 kilitli',
      params: { orderId: 5 },
    });
    const english = await memory.inject({ method: 'GET', path: '/orders-api/lang/de' });
    testMatch.like(english.body, { message: 'Order 5 is locked' });
  });

  test('[server-t173] the items of a multiple error are localized one by one', async () => {
    errorI18n.use(TEXTS);
    const reply = await langServer().inject({
      method: 'GET',
      path: '/orders-api/lang/tr?multi=true',
    });
    testMatch.like(reply.body, {
      message: 'Birden çok hata',
      items: [{ message: 'Sipariş 1 kilitli' }, { message: 'Sipariş 2 kilitli' }],
    });
  });

  test('[server-t174] without error texts the answer is as before; no route answers in the default language', async () => {
    const memory = langServer();
    const plain = await memory.inject({ method: 'GET', path: '/orders-api/lang/tr' });
    assert.equal(plain.headers['Content-Language'], undefined);
    testMatch.like(plain.body, { message: 'Order 5 is locked' });
    errorI18n.use(TEXTS);
    callLanguage.setDefault('tr');
    const missing = await memory.inject({ method: 'GET', path: '/orders-api/nothing' });
    assert.equal(missing.status, 404);
    assert.equal(missing.headers['Content-Language'], 'tr');
    testMatch.like(missing.body, { message: 'GET /orders-api/nothing için yol yok' });
  });

  test('[server-t175] 5xx answers keep their hidden message', () => {
    const translations: Readonly<Record<string, Readonly<Record<string, string>>>> = {
      tr: { DeveloperError: 'Geliştirici hatası' },
    };
    errorI18n.use({ text: (key, locale) => translations[locale]?.[key] });
    callLanguage.setDefault('tr');
    const reply = errorReply(new DeveloperError('test.broken'));
    assert.equal(reply.status, 500);
    assert.equal(reply.headers['Content-Language'], undefined);
    testMatch.like(reply.body, { name: 'leyyo.core.InternalError', message: 'Internal error' });
  });

  test('[server-t176] a locale accepted by a locale package is the Content-Language; texts of its base', async () => {
    // The fallback of a locale to its base is the source's own.
    errorI18n.use({
      text: (key, locale) => TEXTS.text(key, new Intl.Locale(locale).language),
    });
    languagePolicy.use({
      accept: (tag) => new Intl.Locale(tag).toString(),
      negotiate: (header) => header,
      languageOf: (tag) => new Intl.Locale(tag).language,
    });
    const reply = await langServer().inject({
      method: 'GET',
      path: '/orders-api/lang/tr-TR-x-legal',
    });
    assert.equal(reply.headers['Content-Language'], 'tr-TR-x-legal');
    testMatch.like(reply.body, { message: 'Sipariş 5 kilitli' });
  });

  test('[server-t465] the server never reads Accept-Language itself; only the language of the call counts', async () => {
    errorI18n.use(TEXTS);
    const memory = langServer();
    const missing = await memory.inject({
      method: 'GET',
      path: '/orders-api/nothing',
      headers: { 'Accept-Language': 'tr' },
    });
    assert.equal(missing.status, 404);
    assert.notEqual(missing.headers['Content-Language'], 'tr');
    testMatch.like(missing.body, { message: 'No route for GET /orders-api/nothing' });
  });
});

describe('stereotypes', () => {
  test('[server-t177] a controller has the stereotype controller, also when it extends a contract', () => {
    assert.equal(stereotypes.of(OrderController)?.kind, 'controller');
    assert.equal(stereotypes.of(LangController)?.kind, 'controller');
  });
});

@Controller({ path: '/calls' })
class CallController {
  @Get('/:callId')
  @Output('unknown')
  @NoInput()
  read(_input: unknown, ctx: HandlerContext): Promise<Record<string, unknown>> {
    return Promise.resolve({
      method: httpCall.method,
      route: httpCall.route,
      source: callHandler.source ?? null,
      path: httpCall.path,
      invocationId: faasCall.invocationId ?? null,
      isColdStart: faasCall.isColdStart ?? null,
      requestInScope: asl.find(HTTP_REQUEST) !== undefined,
      requestInCtx: ctx.get(HTTP_REQUEST).path,
      callRequestIsRequest: ctx.find(CALL_REQUEST) === ctx.get(HTTP_REQUEST),
      responseInCtx: ctx.find(HTTP_RESPONSE) !== undefined,
      tenantId: callTenant.tenantId ?? null,
      ip: ctx.get(HTTP_REQUEST).ip ?? null,
    });
  }

  @Delete('/:callId')
  @Output('unknown')
  @NoInput()
  drop(): Promise<Record<string, unknown>> {
    return Promise.resolve({ source: callHandler.source ?? null });
  }
}

/** A propagated field, as a service declares one. */
const callTenant = defineAslRules<{ tenantId: string }>('test.server.Tenant', {
  tenantId: { type: 'leyyo.core.PlainText', propagate: true, maxLength: 64 },
});

describe('call fields', () => {
  test('[server-t178] the method, the route template and the raw path are in the context', async () => {
    const memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    httpServer.mount({ controllers: [CallController] });
    const reply = await memory.inject({ method: 'GET', path: '/orders-api/calls/7?x=1' });
    testMatch.like(reply.body, {
      method: 'GET',
      route: '/orders-api/calls/:callId',
      path: '/orders-api/calls/7',
      invocationId: null,
      isColdStart: null,
    });
  });

  test('[server-t343] the route pattern names the call, with its method unless it is GET', async () => {
    const memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    httpServer.mount({ controllers: [CallController] });
    const read = await memory.inject({ method: 'GET', path: '/orders-api/calls/7' });
    testMatch.like(read.body, { source: '/orders-api/calls/:callId' });
    const drop = await memory.inject({ method: 'DELETE', path: '/orders-api/calls/7' });
    testMatch.like(drop.body, { source: 'DELETE /orders-api/calls/:callId' });
  });

  test('[server-t179] the request and the answer are in the handler context only, not in the call scope', async () => {
    const memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    httpServer.mount({ controllers: [CallController] });
    const reply = await memory.inject({ method: 'GET', path: '/orders-api/calls/7' });
    testMatch.like(reply.body, {
      requestInScope: false,
      requestInCtx: '/orders-api/calls/7',
      callRequestIsRequest: true,
      responseInCtx: true,
    });
  });

  test('[server-t180] a function invocation writes its id; only the first one is a cold start', async () => {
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
    testMatch.like((await invoke('inv-1')).body, {
      invocationId: 'inv-1',
      isColdStart: true,
    });
    testMatch.like((await invoke('inv-2')).body, {
      invocationId: 'inv-2',
      isColdStart: false,
    });
  });
  test('[server-t181] an injected request carries the address of its connection', async () => {
    const memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    httpServer.mount({ controllers: [CallController] });
    const from = await memory.inject({
      method: 'GET',
      path: '/orders-api/calls/7',
      ip: '10.0.12.5',
    });
    testMatch.like(from.body, { ip: '10.0.12.5' });
    const none = await memory.inject({ method: 'GET', path: '/orders-api/calls/7' });
    testMatch.like(none.body, { ip: null });
  });
});

describe('propagation', () => {
  test('[server-t182] the fields of the baggage header are set in the call context', async () => {
    const memory = MemoryHttpProvider.create()
      .http({ contextPath: 'orders-api', isBaggageTrusted: true })
      .attach();
    httpServer.mount({ controllers: [CallController] });
    const reply = await memory.inject({
      method: 'GET',
      path: '/orders-api/calls/7',
      headers: { baggage: 'test.server.Tenant.tenantId=%22t-3%22,other=1' },
    });
    testMatch.like(reply.body, { tenantId: 't-3' });
  });

  test('[server-t183] the baggage header is not read by default; SERVER_IS_BAGGAGE_TRUSTED turns it on', async () => {
    const call = (memory: MemoryHttpProvider) =>
      memory.inject({
        method: 'GET',
        path: '/orders-api/calls/7',
        headers: { baggage: 'test.server.Tenant.tenantId=%22t-3%22' },
      });
    const untrusted = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    httpServer.mount({ controllers: [CallController] });
    testMatch.like((await call(untrusted)).body, { tenantId: null });
    httpServer.$testReset();
    provider.$testClear('http-server');
    const env: Record<string, string> = { SERVER_IS_BAGGAGE_TRUSTED: 'true' };
    config.load({ sources: [testTool.source(env)] });
    const trusted = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    httpServer.mount({ controllers: [CallController] });
    testMatch.like((await call(trusted)).body, { tenantId: 't-3' });
    httpServer.$testReset();
    provider.$testClear('http-server');
    const refused = MemoryHttpProvider.create()
      .http({ contextPath: 'orders-api', isBaggageTrusted: false })
      .attach();
    httpServer.mount({ controllers: [CallController] });
    testMatch.like((await call(refused)).body, { tenantId: null });
  });

  test('[server-t184] without a setting of the server, PROPAGATION_TRUSTED_KINDS with http decides', async () => {
    const call = (memory: MemoryHttpProvider) =>
      memory.inject({
        method: 'GET',
        path: '/orders-api/calls/7',
        headers: { baggage: 'test.server.Tenant.tenantId=%22t-3%22' },
      });
    config.load({ sources: [testTool.source({ PROPAGATION_TRUSTED_KINDS: 'event' }, 'env')] });
    const other = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    httpServer.mount({ controllers: [CallController] });
    testMatch.like((await call(other)).body, { tenantId: null });
    httpServer.$testReset();
    provider.$testClear('http-server');
    config.$testReset();
    config.load({ sources: [testTool.source({ PROPAGATION_TRUSTED_KINDS: 'event;http' }, 'env')] });
    const trusted = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    httpServer.mount({ controllers: [CallController] });
    testMatch.like((await call(trusted)).body, { tenantId: 't-3' });
  });
});

describe('reserved path', () => {
  /** A controller of the application at `path`, with one `GET` route. */
  const appController = (path: string) => {
    @Controller({ path })
    class AppController {
      @Get()
      @Output('string')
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

  test('[server-t185] a controller of the application under /leyyo/ stops the start, /leyyo itself too', () => {
    MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    const error = thrown(() => httpServer.mount({ controllers: [appController('/leyyo/x')] }));
    assert.equal(error.code, 'leyyo.http.reserved-path');
    testMatch.like(error.params, {
      path: '/orders-api/leyyo/x',
      method: 'GET',
      target: 'AppController.one',
    });
    for (const path of ['/leyyo', '/leyyo/', '/Leyyo/x']) {
      httpServer.$testReset();
      assert.equal(
        thrown(() => httpServer.mount({ controllers: [appController(path)] })).code,
        'leyyo.http.reserved-path',
      );
    }
  });

  test('[server-t186] /leyyoish and /api/leyyo are routes of the application', async () => {
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [appController('/leyyoish'), appController('/api/leyyo')] });
    assert.equal((await memory.inject({ method: 'GET', path: '/leyyoish' })).body, 'app');
    assert.equal((await memory.inject({ method: 'GET', path: '/api/leyyo' })).body, 'app');
  });

  test('[server-t187] the context path shifts the prefix: /leyyo/ is below it', () => {
    MemoryHttpProvider.create().http({ contextPath: 'api' }).attach();
    assert.equal(
      thrown(() => httpServer.mount({ controllers: [appController('/leyyo')] })).code,
      'leyyo.http.reserved-path',
    );
    httpServer.$testReset();
    provider.$testClear('http-server');
    MemoryHttpProvider.create().http({ contextPath: 'leyyo' }).attach();
    httpServer.mount({ controllers: [appController('/orders')] });
    testMatch.same(httpServer.routes, [{ method: 'GET', path: '/leyyo/orders' }]);
  });

  test('[server-t188] a controller with an FQN under leyyo. may serve /leyyo/; another FQN may not', async () => {
    // Made here, not in the suite: the lifecycle test mounts every controller of the registry.
    @Fqn('leyyo.server.test.ReservedController')
    @Controller({ path: '/leyyo/scheduler' })
    class LeyyoController {
      @Get('/jobs')
      @Output('string')
      jobs(): string {
        return 'leyyo';
      }
    }
    @Fqn('velo.orders.LeyyoLikeController')
    @Controller({ path: '/leyyo/orders' })
    class AcmeController {
      @Get()
      @Output('string')
      one(): string {
        return 'acme';
      }
    }
    const memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    httpServer.mount({ controllers: [LeyyoController] });
    assert.equal(getFqn(LeyyoController), 'leyyo.server.test.ReservedController');
    const reply = await memory.inject({ method: 'GET', path: '/orders-api/leyyo/scheduler/jobs' });
    assert.equal(reply.body, 'leyyo');
    httpServer.$testReset();
    assert.equal(
      thrown(() => httpServer.mount({ controllers: [AcmeController] })).code,
      'leyyo.http.reserved-path',
    );
  });

  test('[server-t771] a controller of any namespace serves the routes of a contract of Leyyo it extends; a route it adds under /leyyo/ and a contract of the application are refused', async () => {
    @Fqn('leyyo.server.test.TextsApi')
    @HttpApi('/leyyo/texts')
    class TextsApi {
      @Get('/:name')
      @Output('string')
      one(): string {
        return 'contract';
      }
    }
    @Fqn('velo.texts.TextController')
    @Controller()
    class TextController extends TextsApi {
      override one(): string {
        return 'velo';
      }
    }
    @Fqn('velo.texts.WideController')
    @Controller()
    class WideController extends TextsApi {
      @Get('/:name/history')
      @Output('string')
      history(): string {
        return 'own';
      }
    }
    @Fqn('velo.texts.OwnApi')
    @HttpApi('/leyyo/own')
    class OwnApi {
      @Get()
      @Output('string')
      one(): string {
        return 'own';
      }
    }
    @Fqn('velo.texts.OwnController')
    @Controller()
    class OwnController extends OwnApi {}

    const memory = MemoryHttpProvider.create().http({ contextPath: 'texts-api' }).attach();
    httpServer.mount({ controllers: [TextController] });
    const reply = await memory.inject({ method: 'GET', path: '/texts-api/leyyo/texts/a' });
    assert.equal(reply.body, 'velo');
    for (const [refused, target] of [
      [WideController, 'WideController.history'],
      [OwnController, 'OwnController.one'],
    ] as const) {
      httpServer.$testReset();
      const error = thrown(() => httpServer.mount({ controllers: [refused] }));
      assert.equal(error.code, 'leyyo.http.reserved-path');
      assert.equal(error.params['target'], target);
    }
  });

  test('[server-t189] an added route under /leyyo/ (below the context path) is refused', () => {
    MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    const error = thrown(() => {
      httpServer.addRoute(route('/orders-api/leyyo/graphql'));
    });
    assert.equal(error.code, 'leyyo.http.reserved-path');
    testMatch.like(error.params, {
      path: '/orders-api/leyyo/graphql',
      method: 'POST',
      target: 'httpServer.addRoute',
    });
    assert.equal(
      thrown(() => {
        httpServer.addRoute(route('/orders-api/leyyo'));
      }).code,
      'leyyo.http.reserved-path',
    );
    httpServer.addRoute(route('/orders-api/leyyoish'));
    httpServer.addRoute(route('/orders-api/graphql'));
    testMatch.same(
      httpServer.routes.map((r) => r.path),
      ['/orders-api/leyyoish', '/orders-api/graphql'],
    );
  });

  test('[server-t190] a route handed to the provider directly is checked too; a Leyyo owner may', async () => {
    const memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    const error = thrown(() => {
      memory.addRoute(route('/orders-api/leyyo/docs'));
    });
    assert.equal(error.code, 'leyyo.http.reserved-path');
    assert.equal(error.params['path'], '/orders-api/leyyo/docs');
    assert.match(String(error.params['target']), /\.addRoute$/);
    @Fqn('leyyo.server.test.DocsOwner')
    class DocsOwner {}
    memory.addRoute({ ...route('/orders-api/leyyo/docs'), owner: DocsOwner });
    assert.equal(
      (await memory.inject({ method: 'POST', path: '/orders-api/leyyo/docs' })).status,
      200,
    );
  });

  test('[server-t191] an upgrade under /leyyo/ is refused before anything else', () => {
    const memory = MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    const error = thrown(() => {
      memory.addUpgrade({ path: '/orders-api/leyyo/ws', handle: () => undefined });
    });
    assert.equal(error.code, 'leyyo.http.reserved-path');
    assert.equal(error.params['method'], undefined);
  });
});

class SearchFilter {
  @Field('leyyo.core.PlainText')
  status!: string;
  @Field('leyyo.core.PlainText | undefined')
  city?: string;
}

class SearchInput {
  @Field(SearchFilter)
  filter!: SearchFilter;
  @Field('List<leyyo.core.PlainText>')
  tags!: string[];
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

describe('nested query', () => {
  test('[server-t192] query: nested turns brackets and dots into objects and lists', async () => {
    const memory = MemoryHttpProvider.create().http({ query: 'nested' }).attach();
    httpServer.mount({ controllers: [SearchController] });
    const reply = await memory.inject({
      method: 'GET',
      path: '/search?filter[status]=open&filter.city=izmir&tags[]=a&tags[]=b',
    });
    testMatch.same(reply.body, { filter: { status: 'open', city: 'izmir' }, tags: ['a', 'b'] });
  });

  test('[server-t193] a prototype key of the query is never set', async () => {
    const memory = MemoryHttpProvider.create().http({ query: 'nested' }).attach();
    httpServer.mount({ controllers: [SearchController] });
    const reply = await memory.inject({
      method: 'GET',
      path: '/search?filter[status]=open&__proto__[polluted]=1&tags=a',
    });
    assert.equal(reply.status, 200);
    assert.equal(({} as Record<string, unknown>)['polluted'], undefined);
  });
});

interface Invoice {
  readonly no: number;
  readonly pdf: Uint8Array;
}

@Controller({ path: '/files' })
class FileController {
  @Get('/report')
  // No @Output: @Download makes the answer from the result (`answers-result` of the core).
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
  @Output('unknown')
  @NoInput()
  export(_input: unknown, ctx?: HandlerContext): Uint8Array {
    if (ctx !== undefined) {
      httpDownload.attach(ctx, { fileName: `export-${String(3)}.bin` });
    }
    return new Uint8Array([1, 2, 3]);
  }
}

describe('downloads', () => {
  function files(): MemoryHttpProvider {
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [FileController] });
    return memory;
  }

  test('[server-t194] @Download with a fixed name sends the text as a file, the name encoded', async () => {
    const reply = await files().inject({ method: 'GET', path: '/files/report' });
    assert.equal(reply.body, 'a,b');
    assert.equal(reply.contentType, 'text/csv');
    assert.equal(
      reply.headers['Content-Disposition'],
      `attachment; filename="rapor ?.csv"; filename*=UTF-8''rapor%20%C5%9F.csv`,
    );
  });

  test('[server-t195] the name and the bytes can come from the result of the method', async () => {
    const reply = await files().inject({ method: 'GET', path: '/files/invoice' });
    testMatch.same(reply.body, new Uint8Array([37, 80, 68, 70]));
    assert.equal(reply.contentType, 'application/pdf');
    assert.equal(reply.headers['Content-Disposition'], 'inline; filename=invoice-7.pdf');
  });

  test('[server-t196] httpDownload.attach names the file inside the handler; bytes default to octet-stream', async () => {
    const reply = await files().inject({ method: 'GET', path: '/files/export' });
    testMatch.same(reply.body, new Uint8Array([1, 2, 3]));
    assert.equal(reply.contentType, 'application/octet-stream');
    assert.equal(reply.headers['Content-Disposition'], 'attachment; filename=export-3.bin');
  });
});

/** Streamed downloads from other sources: a web ReadableStream, text chunks, a wrong item. */
@Controller({ path: '/streamed' })
class StreamedFileController {
  @Get('/web')
  @NoInput()
  @Download({ fileName: 'web.bin' })
  web(): ReadableStream<Uint8Array> {
    const parts = [new Uint8Array([1, 2]), new Uint8Array([3])];
    return new ReadableStream({
      pull(controller) {
        const part = parts.shift();
        if (part === undefined) {
          controller.close();
        } else {
          controller.enqueue(part);
        }
      },
    });
  }

  @Get('/csv')
  @NoInput()
  @Download({ fileName: 'rows.csv', contentType: 'text/csv; charset=utf-8' })
  async *csv(): AsyncGenerator<string> {
    await Promise.resolve();
    yield 'id,name\n';
    yield '1,şule\n';
  }

  @Get('/wrong')
  @NoInput()
  @Download({ fileName: 'wrong.bin' })
  async *wrong(): AsyncGenerator {
    await Promise.resolve();
    yield new Uint8Array([1]);
    yield { not: 'bytes' };
  }
}

describe('streamed downloads where the answer is buffered', () => {
  function streamed(): MemoryHttpProvider {
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [StreamedFileController] });
    return memory;
  }

  test('[server-t403] a web ReadableStream and text chunks are answered as bytes, read to their end', async () => {
    const memory = streamed();
    const web = await memory.inject({ method: 'GET', path: '/streamed/web' });
    assert.equal(web.status, 200);
    assert.equal(web.contentType, 'application/octet-stream');
    testMatch.same(web.body, new Uint8Array([1, 2, 3]));
    const csv = await memory.inject({ method: 'GET', path: '/streamed/csv' });
    assert.equal(csv.contentType, 'text/csv; charset=utf-8');
    assert.equal(csv.headers['Content-Disposition'], 'attachment; filename=rows.csv');
    assert.equal(Buffer.from(csv.body as Uint8Array).toString('utf8'), 'id,name\n1,şule\n');
  });

  test('[server-t404] an item that is neither bytes nor text fails a streamed download', async () => {
    const reply = await streamed().inject({ method: 'GET', path: '/streamed/wrong' });
    assert.equal(reply.status, 500);
    async function* items(): AsyncGenerator {
      await Promise.resolve();
      yield 7;
    }
    const stream = byteStream(items(), 'application/octet-stream', 'Files.wrong');
    const code = await testTool.rejectionCodeOf(async () => {
      for await (const chunk of stream.chunks) {
        assert.fail(`no chunk expected: ${String(chunk)}`);
      }
    });
    assert.equal(code, 'leyyo.http.byte-stream-item');
  });
});

@Controller({ path: '/big' })
class BigController {
  @Get()
  @Output('unknown')
  big(): { items: string[] } {
    return { items: Array.from({ length: 300 }, (_v, i) => `item-${String(i)}`) };
  }
}

describe('what the server does to an answer', () => {
  function big(options: Record<string, unknown>): MemoryHttpProvider {
    const memory = MemoryHttpProvider.create().http(options).attach();
    httpServer.mount({ controllers: [BigController] });
    return memory;
  }

  test('[server-t197] compression picks the first offered encoding the client accepts', async () => {
    const memory = big({ compression: true });
    const brotli = await memory.inject({
      method: 'GET',
      path: '/big',
      headers: { 'Accept-Encoding': 'gzip, br' },
    });
    assert.equal(brotli.headers['Content-Encoding'], 'br');
    assert.equal(brotli.headers['Vary'], 'Accept-Encoding');
    const text = brotliDecompressSync(brotli.body as Uint8Array).toString('utf8');
    assert.equal((JSON.parse(text) as { items: string[] }).items.length, 300);
    const gzip = await memory.inject({
      method: 'GET',
      path: '/big',
      headers: { 'Accept-Encoding': 'gzip, br;q=0' },
    });
    assert.equal(gzip.headers['Content-Encoding'], 'gzip');
    const none = await memory.inject({ method: 'GET', path: '/big' });
    assert.equal(none.headers['Content-Encoding'], undefined);
  });

  test('[server-t198] etag answers 304 to If-None-Match with the same tag', async () => {
    const memory = big({ etag: true });
    const first = await memory.inject({ method: 'GET', path: '/big' });
    const etag = first.headers['ETag'] as string;
    assert.match(etag, /^W\/"/);
    const again = await memory.inject({
      method: 'GET',
      path: '/big',
      headers: { 'If-None-Match': etag },
    });
    assert.equal(again.status, 304);
    assert.equal(again.body, undefined);
  });

  test('[server-t199] serverTiming writes the time of the call', async () => {
    const reply = await big({ serverTiming: true }).inject({ method: 'GET', path: '/big' });
    assert.match(String(reply.headers['Server-Timing']), /^app;dur=\d+\.\d$/);
  });

  test('[server-t200] a body that is not text (a file) is read as bytes', async () => {
    const read = await readBody(
      new Uint8Array([0, 255, 1]),
      { 'content-type': 'application/octet-stream' },
      { bodyLimitBytes: 100, uploadLimitBytes: 100 },
    );
    testMatch.same(read.body, new Uint8Array([0, 255, 1]));
  });

  test('[server-t584] an answer without compression is finished at once, not as a promise', () => {
    const reply = { status: 200, headers: {}, body: { a: 1 } };
    const request = {
      method: 'GET',
      path: '/small',
      headers: {},
    } as unknown as Parameters<typeof replyFinisher.finish>[1];
    const finished = replyFinisher.finish(
      reply,
      request,
      { isEtag: false, isServerTiming: true } as never,
      2,
    );
    assert.ok(!(finished instanceof Promise));
    assert.equal(finished.headers['Server-Timing'], 'app;dur=2.0');
  });

  test('[server-t201] compression runs off the event loop', async () => {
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
    assert.equal(hasTicked, true);
    assert.equal(finished.headers['Content-Encoding'], 'gzip');
    testMatch.same(JSON.parse(gunzipSync(finished.body as Uint8Array).toString('utf8')), body);
  });

  test('[server-t466] the Vary values of CORS, versions and compression are joined, never replaced', async () => {
    const memory = MemoryHttpProvider.create()
      .http({
        compression: { thresholdBytes: 0 },
        cors: { origins: (origin) => origin.endsWith('.example.com') },
      })
      .attach();
    httpServer.mount({ controllers: [VersionedController] });
    const reply = await memory.inject({
      method: 'GET',
      path: '/versioned/7',
      headers: { Origin: 'https://app.example.com', 'Accept-Encoding': 'gzip' },
    });
    assert.equal(reply.headers['Content-Encoding'], 'gzip');
    const names = String(reply.headers['Vary'])
      .split(',')
      .map((i) => i.trim());
    for (const name of ['Origin', 'Accept', 'Accept-Encoding']) {
      assert.ok(names.includes(name), name);
    }
  });

  test('[server-t559] a binary body is the bytes read, the same as rawBody: no second copy of a chunk', async () => {
    async function* chunks(): AsyncIterable<Uint8Array> {
      yield await Promise.resolve(new Uint8Array([1, 2, 3]));
      yield new Uint8Array([4, 5]);
    }
    const read = await readBody(
      chunks(),
      { 'content-type': 'application/offset+octet-stream' },
      { bodyLimitBytes: 100, uploadLimitBytes: 100 },
    );
    assert.ok(read.body instanceof Uint8Array);
    assert.equal(read.body, read.raw);
    testMatch.same([...read.body], [1, 2, 3, 4, 5]);
  });

  test('[server-t467] rawBody is a view of the bytes read, never a copy of them', async () => {
    const concat = vi.spyOn(Buffer, 'concat');
    onTestFinished(() => {
      concat.mockRestore();
    });
    async function* chunks(): AsyncIterable<Uint8Array> {
      yield await Promise.resolve(new TextEncoder().encode('{"a":'));
      yield new TextEncoder().encode('1}');
    }
    const read = await readBody(
      chunks(),
      { 'content-type': 'application/json' },
      { bodyLimitBytes: 100, uploadLimitBytes: 100 },
    );
    const bytes = concat.mock.results[0]?.value as Buffer;
    assert.ok(read.raw !== undefined);
    assert.equal(read.raw.buffer, bytes.buffer);
    assert.equal(read.raw.byteOffset, bytes.byteOffset);
    assert.equal(new TextDecoder().decode(read.raw), '{"a":1}');
    testMatch.same(read.body, { a: 1 });
  });
});

let probePath = 'ops/probes';

@Controller({ path: () => probePath })
class ProbeController {
  @Get('/live')
  @Output('unknown')
  live(): { status: string } {
    return { status: 'UP' };
  }
}

describe('a base path read at mount', () => {
  test('[server-t202] a controller path given as a function is read when the routes are mounted', async () => {
    probePath = 'k8s';
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [ProbeController] });
    testMatch.same((await memory.inject({ method: 'GET', path: '/k8s/live' })).body, {
      status: 'UP',
    });
    assert.equal((await memory.inject({ method: 'GET', path: '/ops/probes/live' })).status, 404);
  });
});

class PageDto {
  @Field('leyyo.core.PlainText')
  title!: string;
}

@Controller({ path: '/pages' })
class PageController {
  @Get('/home')
  @Output(PageDto)
  home(): PageDto {
    return { title: 'Home', secret: 'x' } as PageDto;
  }

  @Get('/empty')
  @Output('undefined')
  empty(): void {
    return undefined;
  }

  @Get('/broken')
  @Output('undefined')
  broken(): void {
    throw new OrderLockedError({ orderId: 3 });
  }

  @Get('/typed')
  @Output('string')
  @NoInput()
  typed(_input: unknown, ctx?: HandlerContext): string {
    ctx?.find(HTTP_RESPONSE)?.setContentType('text/csv');
    return 'a';
  }
}

describe('body writers', () => {
  afterEach(() => {
    httpBodyWriters.$testReset();
  });

  test('[server-t203] a writer of a route writes the body after @Output, in the call context', async () => {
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
    testMatch.same(
      [home.status, home.body, home.contentType],
      [200, '<h1>Home</h1>', 'text/html; charset=utf-8'],
    );
    testMatch.same(seen.slice(0, 2), [{ title: 'Home' }, 'c-9']);
    const empty = await memory.inject({ method: 'GET', path: '/pages/empty' });
    testMatch.same([empty.status, empty.body], [200, '<p>none</p>']);
    const broken = await memory.inject({ method: 'GET', path: '/pages/broken' });
    testMatch.same(
      [broken.status, broken.body, broken.contentType],
      [409, '<p>OrderLockedError</p>', 'text/html'],
    );
    const typed = await memory.inject({ method: 'GET', path: '/pages/typed' });
    assert.equal(typed.status, 500);
  });

  test('[server-t204] a writer that throws answers the error; routes without one stay JSON', async () => {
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
    assert.equal(home.status, 409);
    const empty = await memory.inject({ method: 'GET', path: '/pages/empty' });
    testMatch.same([empty.status, empty.body], [204, undefined]);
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

  @Get('/ticker')
  @EventStream({ source: 'push' })
  @Output(PageDto)
  async *ticker(): AsyncIterable<PageDto> {
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      yield Object.assign(new PageDto(), { title: 'tick' });
    }
  }

  @Get('/endless')
  @EventStream()
  @Output(PageDto)
  async *endless(): AsyncIterable<PageDto> {
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      yield Object.assign(new PageDto(), { title: 'tick' });
    }
  }
}

/** A function platform of the tests: answers by `dispatch`, warns of event streams. */
class FakeFunctionProvider extends HttpFunctionProvider {
  readonly native = undefined;

  static create(): HttpServerSetup<FakeFunctionProvider> {
    return new HttpServerSetup<FakeFunctionProvider>(
      undefined,
      (o: HttpServerSetupOptions, n) => new FakeFunctionProvider(n, o),
    );
  }

  protected constructor(name: string | undefined, options: Readonly<HttpServerSetupOptions>) {
    super('fake-function', name, options.http);
  }
}

@Controller({ path: '/infra', isInternal: true })
class InternalProbeController {
  @Get('/live')
  @Output('string')
  live(): string {
    return 'up';
  }
}

describe('an internal port on a platform with one entry', () => {
  const statusOf = async (server: FakeFunctionProvider): Promise<number> =>
    (
      await server.dispatch({
        method: 'GET',
        path: '/infra/live',
        query: {},
        headers: {},
        body: undefined,
        files: {},
      })
    ).status;

  test('[server-t768] the internal routes are hidden, never served on the one entry, and the developer is told once', async () => {
    const warned = vi.spyOn(developerWarnings, 'warn');
    onTestFinished(() => {
      warned.mockRestore();
    });
    const server = FakeFunctionProvider.create().http({ internalPort: 9_000 }).attach();
    httpServer.mount({ controllers: [InternalProbeController] });
    assert.equal(await statusOf(server), 404);
    const keys = warned.mock.calls.map((c) => c[0]);
    assert.equal(keys.filter((k) => k === 'leyyo.http.internal.port.unserved').length, 1);
  });

  test('[server-t769] without an internal port they are served there, and the server of tests serves them always', async () => {
    const server = FakeFunctionProvider.create().attach();
    httpServer.mount({ controllers: [InternalProbeController] });
    assert.equal(await statusOf(server), 200);
    httpServer.$testReset();
    provider.$testClear('http-server');
    const memory = MemoryHttpProvider.create().http({ internalPort: 9_000 }).attach();
    httpServer.mount({ controllers: [InternalProbeController] });
    assert.equal((await memory.inject({ method: 'GET', path: '/infra/live' })).status, 200);
  });
});

describe('event streams', () => {
  test('[server-t205] an event stream route that does not return an async iterable is a developer error', async () => {
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [FeedController] });
    const reply = await memory.inject({ method: 'GET', path: '/feeds/once' });
    assert.equal(reply.status, 500);
  });
  test('[server-t206] on a platform without streams an endless event stream is stopped after requestTimeoutMs (504)', async () => {
    const memory = MemoryHttpProvider.create()
      .http({ requestTimeoutMs: 100, headersTimeoutMs: 50 })
      .attach();
    httpServer.mount({ controllers: [FeedController] });
    const startedAt = performance.now();
    const reply = await memory.inject({ method: 'GET', path: '/feeds/endless' });
    assert.equal(reply.status, 504);
    testMatch.like(reply.body, { name: 'leyyo.http.StreamBufferTimeoutError' });
    assert.ok(performance.now() - startedAt < 2_000);
  });

  test('[server-t450] bufferReply stops a stream at maxBytes, never reading the rest; under it the answer is whole', async () => {
    let made = 0;
    const export1Mb = async function* (): AsyncIterable<Uint8Array> {
      for (let index = 0; index < 1024; index++) {
        made++;
        yield await Promise.resolve(new Uint8Array(1024));
      }
    };
    const reply = (): HttpReply => ({
      status: 200,
      headers: {},
      body: undefined,
      stream: { format: 'bytes', contentType: 'text/csv', chunks: export1Mb() },
    });
    // The abuse case: a 1 MiB export where only 4 KiB may be taken.
    const refused = await bufferReply(reply(), { maxBytes: 4096 });
    assert.equal(refused.status, 507);
    testMatch.like(refused.body, {
      name: 'leyyo.http.StreamBufferTooLargeError',
      params: { maxBytes: 4096 },
    });
    assert.equal(made, 5, 'the stream is read only up to the chunk that passed the limit');
    made = 0;
    const whole = await bufferReply(reply(), { maxBytes: 1024 * 1024 });
    assert.equal(whole.status, 200);
    assert.equal((whole.body as Uint8Array).byteLength, 1024 * 1024);
    assert.equal(made, 1024);
  });

  test('[server-t451] dispatch passes maxBytes to the stream of the route it answers', async () => {
    MemoryHttpProvider.create().http({ requestTimeoutMs: 5_000 }).attach();
    httpServer.mount({ controllers: [FeedController] });
    const request = {
      method: 'GET' as const,
      path: '/feeds/endless',
      query: {},
      headers: {},
      body: undefined,
      files: {},
    };
    const startedAt = performance.now();
    // An endless stream is stopped at the bytes, long before the request timeout.
    const reply = await httpServer.dispatch(request, { maxBytes: 200 });
    assert.equal(reply.status, 507);
    testMatch.like(reply.body, { name: 'leyyo.http.StreamBufferTooLargeError' });
    assert.ok(performance.now() - startedAt < 2_000);
  });

  test('[server-t207] a function platform warns of an event stream route at mount', () => {
    const warned = vi.spyOn(developerWarnings, 'warn');
    onTestFinished(() => {
      warned.mockRestore();
    });
    FakeFunctionProvider.create().attach();
    httpServer.mount({ controllers: [FeedController] });
    const keys = warned.mock.calls.map((c) => c[0]);
    assert.equal(keys.filter((k) => k === 'leyyo.http.event.stream.buffered').length, 3);
  });
});

class OrderV2Dto {
  @Field('leyyo.core.Integer')
  id!: number;
  @Field('leyyo.core.PlainText')
  name!: string;
}

class OrderKeyDto {
  @Path()
  @Field('leyyo.core.Integer')
  key!: number;
}

class RenameDto {
  @Field('leyyo.core.PlainText')
  name!: string;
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
  @Output('unknown')
  async *feed(): AsyncIterable<{ n: number }> {
    yield await Promise.resolve({ n: 1 });
  }
}

describe('versions', () => {
  const json = (reply: HttpReply): string => replyPayload(reply)?.contentType ?? '';

  test('[server-t208] one path in two versions: no version is 1, Accept picks 2; the answer names 2 only', async () => {
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [VersionedController] });
    const plain = await memory.inject({ method: 'GET', path: '/versioned/7' });
    testMatch.same([plain.status, plain.body], [200, { id: 7, title: 'v1' }]);
    assert.equal(json(plain), 'application/json; charset=utf-8');
    assert.equal(plain.headers['Vary'], 'Accept');
    const two = await memory.inject({
      method: 'GET',
      path: '/versioned/7',
      headers: { Accept: 'application/json; version=2, application/json;q=0.5' },
    });
    // The parameters of version 2 are named its own way (`:key`), matched by position.
    testMatch.same([two.status, two.body], [200, { id: 7, name: 'v2' }]);
    assert.equal(json(two), 'application/json; charset=utf-8; version=2');
    const fallback = await memory.inject({
      method: 'GET',
      path: '/versioned/7',
      headers: { Accept: 'application/json; version=3, application/json;q=0.5' },
    });
    testMatch.same(fallback.body, { id: 7, title: 'v1' });
  });

  test('[server-t209] an unknown version is 406 for Accept and 415 for Content-Type, answered as errors', async () => {
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [VersionedController] });
    const unknown = await memory.inject({
      method: 'GET',
      path: '/versioned/7',
      headers: { Accept: 'application/json; version=3' },
    });
    testMatch.same(
      [unknown.status, (unknown.body as { name: string }).name],
      [406, 'leyyo.http.UnacceptableVersionError'],
    );
    assert.equal(json(unknown), 'application/json; charset=utf-8');
    // A route with only version 2 answers 406 to a client that names none.
    const unnamed = await memory.inject({
      method: 'POST',
      path: '/versioned',
      body: { name: 'x' },
      headers: { 'Content-Type': 'application/json' },
    });
    assert.equal(unnamed.status, 406);
    const body = await memory.inject({
      method: 'POST',
      path: '/versioned',
      body: { name: 'x' },
      headers: { 'Content-Type': 'application/json; version=3' },
    });
    testMatch.same(
      [body.status, (body.body as { name: string }).name],
      [415, 'leyyo.http.UnsupportedVersionError'],
    );
    const created = await memory.inject({
      method: 'POST',
      path: '/versioned',
      body: { name: 'x' },
      headers: { 'Content-Type': 'application/json; version=2' },
    });
    testMatch.same([created.status, created.body], [201, { id: 1, name: 'x' }]);
    assert.equal(json(created), 'application/json; charset=utf-8; version=2');
  });

  test('[server-t210] a stream names its version; two routes of one version are a duplicate, the second closed', async () => {
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [VersionedController] });
    const feed = await memory.inject({
      method: 'GET',
      path: '/versioned/feed/all',
      headers: { Accept: 'application/x-ndjson; version=2' },
    });
    testMatch.same(
      [feed.status, feed.contentType],
      [200, 'application/x-ndjson; charset=utf-8; version=2'],
    );
    httpServer.$testReset();
    // Made here: a controller of the module would stop every test that mounts them all.
    @Controller({ path: '/twice' })
    class TwiceController {
      @Get()
      @Version(2)
      @Output('number')
      a(): Promise<number> {
        return Promise.resolve(1);
      }

      @Get()
      @Version(2)
      @Output('number')
      b(): Promise<number> {
        return Promise.resolve(2);
      }
    }
    const warned = vi.spyOn(developerWarnings, 'warn');
    onTestFinished(() => {
      warned.mockRestore();
    });
    httpServer.mount({ controllers: [TwiceController] });
    const duplicate = warned.mock.calls.find((c) => c[0] === 'leyyo.server.route.duplicate');
    testMatch.like(duplicate?.[2], {
      version: 2,
      targets: ['TwiceController.a', 'TwiceController.b'],
      closed: 'TwiceController.b',
      // The warning names the key of the error the closed route would answer with.
      error: 'leyyo.http.duplicate-route',
    });
    const answer = await memory.inject({
      method: 'GET',
      path: '/twice',
      headers: { Accept: 'application/json; version=2' },
    });
    testMatch.same([answer.status, answer.body], [200, 1]);
  });
});

@Controller({ path: '/go' })
class RedirectController {
  @Get('/home')
  @Redirect('/start')
  @Output('undefined')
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
  @Output('undefined')
  away(): void {
    return undefined;
  }

  @Get('/pay')
  @Redirect('https://pay.example.com/start', { isExternal: true })
  @Output('undefined')
  pay(): void {
    return undefined;
  }

  @Get('/sneaky')
  @Redirect('//evil.example.com')
  @Output('undefined')
  sneaky(): void {
    return undefined;
  }

  @Post('/inside')
  @Output('unknown')
  @NoInput()
  inside(_input: unknown, ctx?: HandlerContext): { ok: boolean } {
    if (ctx !== undefined) {
      httpRedirect.to(ctx, '/done', { status: 307 });
    }
    return { ok: true };
  }
}

describe('redirects', () => {
  function go(): MemoryHttpProvider {
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [RedirectController] });
    return memory;
  }

  test('[server-t211] @Redirect answers 302 after GET and 303 after POST, with Location and no body', async () => {
    const memory = go();
    const home = await memory.inject({ method: 'GET', path: '/go/home' });
    testMatch.same([home.status, home.headers['Location'], home.body], [302, '/start', undefined]);
    const created = await memory.inject({ method: 'POST', path: '/go/orders', body: {} });
    testMatch.same(
      [created.status, created.headers['Location'], created.body],
      [303, '/orders/5', undefined],
    );
  });

  test('[server-t212] an address from the result; undefined answers as usual; status and httpRedirect.to', async () => {
    const memory = go();
    const first = await memory.inject({ method: 'GET', path: '/go/maybe/1' });
    testMatch.same([first.status, first.headers['Location']], [308, '/first']);
    const other = await memory.inject({ method: 'GET', path: '/go/maybe/2' });
    testMatch.same(
      [other.status, other.headers['Location'], other.body],
      [200, undefined, { id: 2, title: 'maybe' }],
    );
    const inside = await memory.inject({ method: 'POST', path: '/go/inside', body: {} });
    testMatch.same(
      [inside.status, inside.headers['Location'], inside.body],
      [307, '/done', undefined],
    );
  });

  test('[server-t213] another site needs isExternal; a protocol-relative address never goes', async () => {
    const memory = go();
    const away = await memory.inject({ method: 'GET', path: '/go/away' });
    testMatch.same([away.status, away.headers['Location']], [500, undefined]);
    const pay = await memory.inject({ method: 'GET', path: '/go/pay' });
    testMatch.same([pay.status, pay.headers['Location']], [302, 'https://pay.example.com/start']);
    const sneaky = await memory.inject({ method: 'GET', path: '/go/sneaky' });
    assert.equal(sneaky.status, 500);
    assert.equal(
      thrown(() => {
        httpRedirect.to({ find: () => undefined } as unknown as HandlerContext, '/x');
      }).code,
      'leyyo.http.redirect.no-answer',
    );
  });

  test('[server-t214] an address with a control character or whitespace never goes', () => {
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
      assert.equal(
        thrown(() => {
          httpRedirect.to(ctx, location);
        }).code,
        'leyyo.http.redirect.invalid-location',
        JSON.stringify(location),
      );
    }
    httpRedirect.to(ctx, '/orders/7?tab=a%20b');
  });
});

describe('static files', () => {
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

  test("[server-t215] the application's file wins over a package's; another folder; below the context path", async () => {
    const pkg = folderWith({ 'assets/site/logo.svg': '<svg/>', 'assets/site/base.css': 'pkg' });
    packageAssets.add('@acme/theme', pathToFileURL(path.join(pkg, 'guard.js')).href);
    packageAssets.useAppDir(folderWith({ 'site/base.css': 'app' }));
    httpStatic.serve('/assets', { folder: 'site', cacheControl: 'no-cache', hashedNames: false });
    const memory = MemoryHttpProvider.create().http({ contextPath: 'shop' }).attach();
    httpServer.mount({ controllers: [] });
    const css = await memory.inject({ method: 'GET', path: '/shop/assets/base.css' });
    testMatch.same(
      [css.status, css.contentType, css.headers['Cache-Control']],
      [200, 'text/css; charset=utf-8', 'no-cache'],
    );
    assert.equal(new TextDecoder().decode(css.body as Uint8Array), 'app');
    const logo = await memory.inject({ method: 'GET', path: '/shop/assets/logo.svg' });
    testMatch.same([logo.status, logo.contentType], [200, 'image/svg+xml']);
    assert.equal((await memory.inject({ method: 'GET', path: '/assets/logo.svg' })).status, 404);
  });

  test('[server-t216] a wrong path or folder, an overlap and a path under /leyyo/ are developer errors', () => {
    assert.equal(
      thrown(() => {
        httpStatic.serve('static');
      }).code,
      'leyyo.http.static.invalid-path',
    );
    assert.equal(
      thrown(() => {
        httpStatic.serve('/static/');
      }).code,
      'leyyo.http.static.invalid-path',
    );
    assert.equal(
      thrown(() => {
        httpStatic.serve('/s', { folder: '../src' });
      }).code,
      'leyyo.http.static.invalid-folder',
    );
    assert.equal(
      thrown(() => {
        httpStatic.serve('/s', { folder: '/etc' });
      }).code,
      'leyyo.http.static.invalid-folder',
    );
    assert.equal(
      thrown(() => {
        httpStatic.serve('/leyyo/files');
      }).code,
      'leyyo.http.reserved-path',
    );
    httpStatic.serve('/static');
    assert.equal(
      thrown(() => {
        httpStatic.serve('/static');
      }).code,
      'leyyo.http.static.duplicate-path',
    );
    assert.equal(
      thrown(() => {
        httpStatic.serve('/static/img');
      }).code,
      'leyyo.http.static.duplicate-path',
    );
  });

  test('[server-t217] a route of a controller wins over a file of the same path', async () => {
    packageAssets.useAppDir(folderWith({ 'public/1': 'file' }));
    httpStatic.serve('/orders');
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [OrderController] });
    const order = await memory.inject({ method: 'GET', path: '/orders/1' });
    testMatch.like(order.body, { id: 1 });
  });

  test('[server-t218] a file and its range are read as they are written, never whole into memory', async () => {
    packageAssets.useAppDir(folderWith({ 'public/big.txt': '0123456789'.repeat(1000) }));
    httpStatic.serve('/static');
    const readFile = vi.spyOn(fs.promises, 'readFile');
    try {
      const reply = await httpStatic.answer(
        { method: 'GET', path: '/static/big.txt', headers: { range: 'bytes=10-14' } },
        '',
      );
      assert.equal(reply?.status, 206);
      assert.equal(reply.body, undefined);
      assert.equal(reply.headers['Content-Length'], '5');
      assert.equal(reply.stream?.format, 'bytes');
      const parts: Buffer[] = [];
      for await (const chunk of reply.stream.chunks) {
        parts.push(Buffer.from(chunk));
      }
      assert.equal(Buffer.concat(parts).toString(), '01234');
      assert.equal(readFile.mock.calls.length, 0);
    } finally {
      readFile.mockRestore();
    }
  });
  test('[server-t219] a small file is hashed once for concurrent requests; a large one is tagged by size and time', async () => {
    packageAssets.useAppDir(
      folderWith({
        'public/small.txt': 'small',
        'public/large.bin': 'x'.repeat(1024 * 1024 + 1),
      }),
    );
    httpStatic.serve('/static');
    const ask = (file: string, headers: Record<string, string> = {}) =>
      httpStatic.answer({ method: 'GET', path: `/static/${file}`, headers }, '');
    const [first, second] = await Promise.all([ask('small.txt'), ask('small.txt')]);
    assert.equal(first?.headers['ETag'], second?.headers['ETag']);
    assert.match(String(first?.headers['ETag']), /^"[\w-]{27}"$/);
    const large = await ask('large.bin', { range: 'bytes=0-0' });
    const tag = String(large?.headers['ETag']);
    assert.match(tag, /^"100001-[0-9a-f]+"$/);
    assert.equal((await ask('large.bin', { 'if-none-match': tag }))?.status, 304);
  });
});

describe('multipart limits', () => {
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

  test('[server-t486] a file name that is empty after its path or only dots takes the name of its field', async () => {
    for (const given of ['..', '.', 'a/..']) {
      const text =
        `--b\r\nContent-Disposition: form-data; name="photo"; filename="${given}"\r\n` +
        'Content-Type: image/png\r\n\r\nxyz\r\n--b--\r\n';
      const read = await readBody(new TextEncoder().encode(text), MULTIPART, {
        bodyLimitBytes: 200,
        uploadLimitBytes: 1000,
      });
      assert.equal(read.files['photo']?.[0]?.name, 'photo', given);
    }
  });

  test('[server-t220] fields count: within bodyLimitBytes, with the files within uploadLimitBytes, 1000 parts', async () => {
    const large = new FormData();
    large.append('caption', 'x'.repeat(300));
    await assert.rejects(
      readBody(...(await formOf(large)), { bodyLimitBytes: 200, uploadLimitBytes: 10_000 }),
      BodyTooLargeError,
    );
    const spread = new FormData();
    for (let index = 0; index < 10; index++) {
      spread.append(`f${String(index)}`, 'x'.repeat(30));
    }
    await assert.rejects(
      readBody(...(await formOf(spread)), { bodyLimitBytes: 200, uploadLimitBytes: 10_000 }),
      BodyTooLargeError,
    );
    const mixed = new FormData();
    mixed.append('caption', 'x'.repeat(150));
    mixed.append('file', new Blob(['y'.repeat(900)]), 'a.bin');
    await assert.rejects(
      readBody(...(await formOf(mixed)), { bodyLimitBytes: 200, uploadLimitBytes: 1000 }),
      UploadTooLargeError,
    );
    const many = new FormData();
    for (let index = 0; index < 1001; index++) {
      many.append('f', '');
    }
    await assert.rejects(
      readBody(...(await formOf(many)), {
        bodyLimitBytes: 1_000_000,
        uploadLimitBytes: 10_000_000,
      }),
      TooManyPartsError,
    );
    const fine = new FormData();
    fine.append('caption', 'front');
    testMatch.like(
      await readBody(...(await formOf(fine)), { bodyLimitBytes: 200, uploadLimitBytes: 1000 }),
      { body: { caption: 'front' } },
    );
  });

  test('[server-t221] stops reading an endless form once the limit is passed', async () => {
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
    await assert.rejects(
      readBody(endless(), MULTIPART, { bodyLimitBytes: 200, uploadLimitBytes: 4096 }),
      UploadTooLargeError,
    );
    await vi.waitFor(
      () => {
        assert.equal(source.isStopped, true);
      },
      { timeout: 250, interval: 5 },
    );
  });

  test('[server-t575] a body past the drain limit is answered at once and its rest dropped as it comes; the request ends on its connection', async () => {
    /** A request of `head` and 12 MiB more, far past the drain limit, that ends. */
    function request(head: string): Readable {
      return Readable.from(
        (function* () {
          yield Buffer.from(head);
          for (let i = 0; i < 192; i++) {
            yield Buffer.alloc(64 * 1024, 'x');
          }
        })(),
      );
    }
    const form = request(HEAD);
    const cut = await testTool.rejectionOf(
      readBody(form, MULTIPART, { bodyLimitBytes: 200, uploadLimitBytes: 4096 }),
    );
    assert.ok(cut instanceof UploadTooLargeError);
    // No close: a close while the client writes reaches it as a reset before the answer.
    assert.equal(errorReply(cut).headers['Connection'], undefined);
    // Read to its end, never cut: `finished` rejects on a close before the end.
    await finished(form);
    assert.equal(form.readableEnded, true);
    const json = request('{"a":"');
    const tooLarge = await testTool.rejectionOf(
      readBody(
        json,
        { 'content-type': 'application/json' },
        { bodyLimitBytes: 200, uploadLimitBytes: 4096 },
      ),
    );
    assert.ok(tooLarge instanceof BodyTooLargeError);
    await finished(json);
    assert.equal(json.readableEnded, true);
    assert.equal(BODY_LINGER_MS, 5_000);
  });

  test('[server-t222] a source that fails mid-upload (a client gone) rejects the read', async () => {
    async function* dropped(): AsyncIterable<Uint8Array> {
      yield Buffer.from(HEAD);
      await Promise.resolve();
      throw new Error('aborted');
    }
    await assert.rejects(
      readBody(dropped(), MULTIPART, { bodyLimitBytes: 200, uploadLimitBytes: 4096 }),
      InvalidBodyError,
    );
  });

  test('[server-t223] a form that ends inside a file, without its closing boundary, rejects the read', async () => {
    const cut = Buffer.from(`${HEAD}${'x'.repeat(100)}`);
    await assert.rejects(
      readBody(cut, MULTIPART, { bodyLimitBytes: 200, uploadLimitBytes: 4096 }),
      InvalidBodyError,
    );
  });

  test("[server-t492] a file past the maxSizeBytes of its field stops an endless form at once, with the field's limit", async () => {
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
    const uploadFields = new Map([['f', { field: 'photo', maxSizeBytes: 10 }]]);
    await assert.rejects(
      readBody(endless(), MULTIPART, {
        bodyLimitBytes: 200,
        uploadLimitBytes: 1_000_000_000,
        uploadFields,
      }),
      (e: unknown) => {
        assert.ok(e instanceof UploadTooLargeError);
        testMatch.like(e.params, { field: 'photo', maxSizeBytes: 10 });
        return true;
      },
    );
    await vi.waitFor(
      () => {
        assert.equal(source.isStopped, true);
      },
      { timeout: 250, interval: 5 },
    );
    const fits = await readBody(
      new TextEncoder().encode(`${HEAD}0123456789\r\n--b--\r\n`),
      MULTIPART,
      { bodyLimitBytes: 200, uploadLimitBytes: 1000, uploadFields },
    );
    assert.equal(fits.files['f']?.[0]?.size, 10);
  });

  test('[server-t493] a file of a field the route does not declare is refused before any of it is kept', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-unexpected-'));
    onTestFinished(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const text =
      `--b\r\nContent-Disposition: form-data; name="photo"; filename="a.png"\r\n` +
      'Content-Type: image/png\r\n\r\npng\r\n' +
      `--b\r\nContent-Disposition: form-data; name="other"; filename="b.bin"\r\n` +
      'Content-Type: application/octet-stream\r\n\r\nxyz\r\n--b--\r\n';
    const limits = {
      bodyLimitBytes: 200,
      uploadLimitBytes: 1000,
      uploads: { storage: 'temp' as const, dir },
    };
    await assert.rejects(
      readBody(new TextEncoder().encode(text), MULTIPART, {
        ...limits,
        uploadFields: new Map([['photo', { field: 'photo' }]]),
      }),
      (e: unknown) => {
        assert.ok(e instanceof UnexpectedUploadError);
        testMatch.like(e.params, { field: 'other' });
        return true;
      },
    );
    // A route that takes no files at all refuses the first one.
    await assert.rejects(
      readBody(new TextEncoder().encode(text), MULTIPART, { ...limits, uploadFields: new Map() }),
      UnexpectedUploadError,
    );
    await vi.waitFor(() => {
      assert.deepEqual(
        fs.readdirSync(dir).filter((n) => n.startsWith(UPLOAD_FILE_PREFIX)),
        [],
      );
    });
    // Without the route's fields (a route a package adds), any field is taken.
    const read = await readBody(new TextEncoder().encode(text), MULTIPART, {
      bodyLimitBytes: 200,
      uploadLimitBytes: 1000,
    });
    assert.deepEqual(Object.keys(read.files), ['photo', 'other']);
  });

  test('[server-t498] a part with an empty name is a field like any other, never a failed read', async () => {
    const text =
      `--b\r\nContent-Disposition: form-data; name=""\r\n\r\nvalue\r\n` +
      `--b\r\nContent-Disposition: form-data; name="note"\r\n\r\nhi\r\n--b--\r\n`;
    const read = await readBody(new TextEncoder().encode(text), MULTIPART, {
      bodyLimitBytes: 200,
      uploadLimitBytes: 1000,
    });
    testMatch.like(read.body, { note: 'hi' });
    const file =
      `--b\r\nContent-Disposition: form-data; name=""; filename="a.png"\r\n` +
      'Content-Type: image/png\r\n\r\npng\r\n--b--\r\n';
    await assert.rejects(
      readBody(new TextEncoder().encode(file), MULTIPART, {
        bodyLimitBytes: 200,
        uploadLimitBytes: 1000,
        uploadFields: new Map([['photo', { field: 'photo' }]]),
      }),
      UnexpectedUploadError,
    );
  });

  test('[server-t494] a form with more files than MULTIPART_FILES_LIMIT is refused, far below the parts limit', async () => {
    const formWith = (count: number): FormData => {
      const form = new FormData();
      for (let index = 0; index < count; index++) {
        form.append('f', new Blob([]), 'e.bin');
      }
      return form;
    };
    const limits = { bodyLimitBytes: 1_000_000, uploadLimitBytes: 10_000_000 };
    const fits = await readBody(...(await formOf(formWith(MULTIPART_FILES_LIMIT))), limits);
    assert.equal(fits.files['f']?.length, MULTIPART_FILES_LIMIT);
    await assert.rejects(
      readBody(...(await formOf(formWith(MULTIPART_FILES_LIMIT + 1))), limits),
      (e: unknown) => {
        assert.ok(e instanceof TooManyFilesError);
        testMatch.like(e.params, { limit: MULTIPART_FILES_LIMIT });
        return true;
      },
    );
  });
});

describe('request targets', () => {
  test('[server-t224] refuses empty, dot and backslash segments, also percent-encoded; the query is free', () => {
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
      assert.throws(
        () => {
          requestTarget.check(target);
        },
        InvalidPathError,
        target,
      );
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
      assert.doesNotThrow(() => {
        requestTarget.check(target);
      }, target);
    }
  });

  test('[server-t582] split gives the path and the query new URL gives, without new URL for a plain target', () => {
    for (const target of [
      '/',
      '/orders/7',
      '/orders/7?',
      '/orders/7?limit=10&offset=20',
      '/a/b?x=1&x=2&y=%20z+w',
      "/it's?name=o'neil",
      '/sp ace?q=a b',
      '/q"uote?<x>={y}',
      '/frag#ment',
      '/a?b#c',
      '/%41%zz/caf%C3%A9?%41=1',
      '/a:b@c;d=e,f!$&()*+~',
      '/ü/ğ?ş=1',
      '/a|b^c`d?e|f',
    ]) {
      const url = new URL(target, 'http://localhost');
      testMatch.same(
        requestTarget.split(target),
        { path: url.pathname, search: url.search },
        target,
      );
    }
  });

  test('[server-t225] a function platform refuses such a path before its routes', async () => {
    const memory = server();
    const reply = await memory.inject({ method: 'GET', path: '/orders-api//orders/2' });
    assert.equal(reply.status, 400);
    testMatch.like(reply.body, { name: 'leyyo.http.InvalidPathError' });
    const dotted = await memory.inject({ method: 'GET', path: '/orders-api/x/%2e%2e/orders/2' });
    assert.equal(dotted.status, 400);
    assert.equal(
      (await memory.inject({ method: 'GET', path: '/orders-api/orders/2' })).status,
      200,
    );
  });
});

describe('form fields', () => {
  test('[server-t226] a field named after a member of Object.prototype stays an own field', async () => {
    const form = parseForm('__proto__=a&__proto__=b&toString=x&constructor=y&title=t');
    assert.equal(Object.getPrototypeOf(form), Object.prototype);
    assert.equal(Object.hasOwn(form, '__proto__'), true);
    testMatch.same(Object.getOwnPropertyDescriptor(form, '__proto__')?.value, ['a', 'b']);
    assert.equal(Object.getOwnPropertyDescriptor(form, 'toString')?.value, 'x');
    assert.equal(Object.getOwnPropertyDescriptor(form, 'constructor')?.value, 'y');
    assert.equal(form['title'], 't');
    const read = await readBody(
      Buffer.from('__proto__=a&__proto__=b'),
      { 'content-type': 'application/x-www-form-urlencoded' },
      { bodyLimitBytes: 200, uploadLimitBytes: 1000 },
    );
    assert.equal(Object.getPrototypeOf(read.body), Object.prototype);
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
    assert.equal(Object.getPrototypeOf(body), Object.prototype);
    testMatch.same(Object.getOwnPropertyDescriptor(body, '__proto__')?.value, ['a', 'b']);
    assert.equal(Object.getOwnPropertyDescriptor(body, 'toString')?.value, 'x');
  });

  test('[server-t726] a file in a field named after a member of Object.prototype is read like any other', async () => {
    for (const name of ['__proto__', 'constructor', 'toString', 'photo']) {
      const part = (file: string): string =>
        `--b\r\nContent-Disposition: form-data; name="${name}"; filename="${file}"\r\n` +
        'Content-Type: image/png\r\n\r\npng\r\n';
      const read = await readBody(
        new TextEncoder().encode(`${part('a.png')}${part('b.png')}--b--\r\n`),
        { 'content-type': 'multipart/form-data; boundary=b' },
        { bodyLimitBytes: 200, uploadLimitBytes: 1000 },
      );
      assert.equal(Object.getPrototypeOf(read.files), Object.prototype, name);
      testMatch.same(Object.keys(read.files), [name]);
      const files = Object.getOwnPropertyDescriptor(read.files, name)?.value as { name: string }[];
      testMatch.same(
        files.map((f) => f.name),
        ['a.png', 'b.png'],
      );
    }
  });

  test('[server-t727] a form that fails once its files are read rejects the read, never the process', async () => {
    const spy = vi.spyOn(MultipartForm.prototype, 'addFile').mockImplementation(() => {
      throw new Error('broken');
    });
    try {
      await assert.rejects(
        readBody(
          new TextEncoder().encode(
            '--b\r\nContent-Disposition: form-data; name="photo"; filename="a.png"\r\n' +
              'Content-Type: image/png\r\n\r\npng\r\n--b--\r\n',
          ),
          { 'content-type': 'multipart/form-data; boundary=b' },
          { bodyLimitBytes: 200, uploadLimitBytes: 1000 },
        ),
        /broken/,
      );
    } finally {
      spy.mockRestore();
    }
  });

  test('[server-t227] MultipartForm counts fields and files against their limits', () => {
    const form = new MultipartForm({ bodyLimitBytes: 20, uploadLimitBytes: 50 });
    form.addField('a', 'x', 'x');
    form.addField('__proto__', 'y', 'y');
    assert.equal(Object.getPrototypeOf(form.fields), Object.prototype);
    assert.throws(() => {
      form.addField('b', 'x'.repeat(30), 'x'.repeat(30));
    }, BodyTooLargeError);
    const files = new MultipartForm({ bodyLimitBytes: 20, uploadLimitBytes: 50 });
    files.countFile('f', 40);
    assert.throws(() => {
      files.countFile('f', 20);
    }, UploadTooLargeError);
    assert.throws(() => {
      new MultipartForm({ bodyLimitBytes: 20, uploadLimitBytes: 50 }).addField('a', '', '', true);
    }, BodyTooLargeError);
  });
});

describe('gRPC bodies', () => {
  test('[server-t228] gRPC and gRPC-Web bodies stay bytes, JSON-framed ones too', async () => {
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
      assert.ok(read.body instanceof Uint8Array, type);
    }
    const json = await readBody(
      Buffer.from('{"a":1}'),
      { 'content-type': 'Application/JSON' },
      {
        bodyLimitBytes: 200,
        uploadLimitBytes: 1000,
      },
    );
    testMatch.same(json.body, { a: 1 });
  });
});

describe('streams written to a writable', () => {
  test('[server-t229] a target gone before the first chunk stops the stream and closes its chunks', async () => {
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
    assert.equal(stop.mock.calls.length, 1);
    const isClosed = (): boolean => closed.isClosed;
    await vi.waitFor(() => {
      assert.equal(isClosed(), true);
    });
  });

  test('[server-t334] a client that goes away stops a stream waiting for its next item at once', async () => {
    const target = new Writable({
      write(_chunk, _encoding, done) {
        done();
      },
    });
    const stop = vi.fn();
    // The first item comes, then the stream waits (an SSE feed between events).
    let count = 0;
    const chunks: AsyncIterable<string> = {
      [Symbol.asyncIterator]: () => ({
        next: () =>
          count++ === 0
            ? Promise.resolve({ done: false, value: 'x' })
            : new Promise<IteratorResult<string>>(() => undefined),
      }),
    };
    pipeStream({ format: 'sse', contentType: 'text/event-stream', chunks, stop }, target);
    await testTool.settle(5);
    assert.equal(stop.mock.calls.length, 0);
    target.destroy();
    await vi.waitFor(() => {
      assert.equal(stop.mock.calls.length, 1);
    });
  });
});

describe('starting the server', () => {
  test('[server-t230] a second listen while one runs waits for it; the provider listens once, a close during it closes what it opened', async () => {
    const memory = memoryServer([]);
    let open: () => void = () => undefined;
    const gate = new Promise<{ host: string; port: number }>((resolve) => {
      open = () => {
        resolve({ host: 'memory', port: 0 });
      };
    });
    const listened = vi.spyOn(memory, 'listen').mockImplementation(() => gate);
    const closed = vi.spyOn(memory, 'close');
    const first = httpServer.listen();
    const second = httpServer.listen();
    assert.equal(first, second);
    const closing = httpServer.close();
    await testTool.settle(10);
    assert.equal(closed.mock.calls.length, 0);
    open();
    await Promise.all([first, closing]);
    assert.equal(listened.mock.calls.length, 1);
    assert.equal(closed.mock.calls.length, 1);
  });

  test('[server-t660] the start logs a line per route on a developer machine, only the count elsewhere', async () => {
    const routesOf = async (environment: string): Promise<string[]> => {
      httpServer.$testReset();
      provider.$testClear('http-server');
      config.load({ sources: [testTool.source({ DEPLOY_ENV: environment })] });
      const lines = logger.$testCapture();
      memoryServer([OrderController]);
      await httpServer.listen();
      await httpServer.close();
      assert.equal(lines.filter((l) => l.message === 'http server listening').length, 1);
      return lines
        .filter((l) => l.message === 'route')
        .map((l) => `${String(l.fields?.['method'])} ${String(l.fields?.['path'])}`);
    };
    const shown = await routesOf('development');
    assert.ok(shown.length > 0);
    assert.ok(shown.every((r) => r.includes(' /orders-api/')));
    testMatch.same(await routesOf('production'), []);
  });

  test('[server-t502] a listen that outlasts close is cleaned up when it eventually opens', async () => {
    vi.useFakeTimers();
    const memory = memoryServer([]);
    const late = Promise.withResolvers<{ host: string; port: number }>();
    const listened = vi.spyOn(memory, 'listen').mockReturnValueOnce(late.promise);
    const closed = vi.spyOn(memory, 'close');
    const opening = httpServer.listen();

    try {
      const closing = httpServer.close({ timeoutMs: 40 });
      await vi.advanceTimersByTimeAsync(20);
      assert.deepEqual(closed.mock.calls, [[{ timeoutMs: 0 }]]);
      await vi.advanceTimersByTimeAsync(20);
      await closing;
      await assert.rejects(httpServer.listen());
      assert.equal(listened.mock.calls.length, 1);

      late.resolve({ host: 'memory', port: 0 });
      await opening;
      await vi.advanceTimersByTimeAsync(0);
      assert.deepEqual(closed.mock.calls, [[{ timeoutMs: 0 }], [{ timeoutMs: 0 }]]);
      await httpServer.listen();
      assert.equal(listened.mock.calls.length, 2);
    } finally {
      late.resolve({ host: 'memory', port: 0 });
      await opening;
      await httpServer.close();
      vi.useRealTimers();
    }
  });

  test('[server-t503] concurrent close calls share a provider close that outlasts the deadline', async () => {
    vi.useFakeTimers();
    const memory = memoryServer([]);
    const providerClose = Promise.withResolvers<undefined>();
    const closed = vi.spyOn(memory, 'close').mockReturnValueOnce(providerClose.promise);

    try {
      await httpServer.listen();
      const first = httpServer.close({ timeoutMs: 25 });
      const second = httpServer.close({ timeoutMs: 25 });
      await vi.advanceTimersByTimeAsync(25);
      await Promise.all([first, second]);
      assert.equal(closed.mock.calls.length, 1);
      await assert.rejects(httpServer.listen());
    } finally {
      providerClose.resolve(undefined);
      await httpServer.close();
      vi.useRealTimers();
    }
  });

  test('[server-t231] a failed listen is forgotten: the next one tries again', async () => {
    const memory = memoryServer([]);
    const listened = vi
      .spyOn(memory, 'listen')
      .mockImplementationOnce(() => Promise.reject(new ConflictError()))
      .mockImplementationOnce(() => Promise.resolve({ host: 'memory', port: 0 }));
    await assert.rejects(httpServer.listen());
    await httpServer.listen();
    assert.equal(listened.mock.calls.length, 2);
  });
});

describe('the write stall limit of streams', () => {
  test('[server-t232] 60 seconds by default; the setup sets it, 0 turns it off, an invalid value is a developer error', () => {
    assert.equal(memoryServer([]).streamWriteStallMs, 60_000);
    httpServer.$testReset();
    provider.$testClear('http-server');
    assert.equal(
      MemoryHttpProvider.create().http({ streamWriteStallMs: 0 }).attach().streamWriteStallMs,
      0,
    );
    provider.$testClear('http-server');
    for (const streamWriteStallMs of [-1, 1.5, 2 ** 31, Number.NaN]) {
      assert.equal(
        thrown(() => MemoryHttpProvider.create().http({ streamWriteStallMs }).attach()).code,
        'leyyo.http.stream-write-stall',
      );
    }
  });

  test('[server-t233] the time a stream waits for its own items never counts; a target that takes nothing is cut once', async () => {
    const chunks = async function* (waitMs: number): AsyncIterable<string> {
      for (let index = 0; index < 3; index++) {
        await testTool.settle(waitMs);
        yield 'x';
      }
    };
    const written: string[] = [];
    const reading = new Writable({
      write(chunk: Buffer, _encoding, done) {
        written.push(chunk.toString());
        done();
      },
    });
    const slow = guardStall(
      {
        format: 'ndjson',
        contentType: 'application/x-ndjson',
        chunks: chunks(80),
        writeStallMs: 30,
      },
      reading,
    );
    for await (const chunk of slow) {
      reading.write(chunk);
    }
    testMatch.same(written, ['x', 'x', 'x']);
    assert.equal(reading.destroyed, false);
    // A target that never takes a chunk: the writer never asks for the next one.
    const stop = vi.fn();
    const stuck = new Writable({
      write() {
        // Never done: the client reads nothing.
      },
    });
    const iterator = guardStall(
      {
        format: 'ndjson',
        contentType: 'application/x-ndjson',
        chunks: chunks(0),
        stop,
        writeStallMs: 30,
      },
      stuck,
    )[Symbol.asyncIterator]();
    assert.equal((await iterator.next()).done, false);
    await vi.waitFor(() => {
      assert.equal(stuck.destroyed, true);
    });
    assert.equal(stop.mock.calls.length, 1);
  });

  test('[server-t234] SERVER_STREAM_WRITE_STALL_MS sets it; the setup wins; an invalid value fails the load', () => {
    config.load({ sources: [testTool.source({ SERVER_STREAM_WRITE_STALL_MS: '5000' }, 'env')] });
    assert.equal(memoryServer([]).streamWriteStallMs, 5_000);
    httpServer.$testReset();
    provider.$testClear('http-server');
    assert.equal(
      MemoryHttpProvider.create().http({ streamWriteStallMs: 0 }).attach().streamWriteStallMs,
      0,
    );
    config.$testReset();
    for (const value of ['-1', '2147483648']) {
      assert.throws(() => {
        config.load({ sources: [testTool.source({ SERVER_STREAM_WRITE_STALL_MS: value }, 'env')] });
      });
      config.$testReset();
    }
  });
  test('[server-t548] server-sent events take the smaller of their own limit (5 seconds) and the stream limit', () => {
    interface Staller {
      _stallOf(contentType: string): { writeStallMs: number; writeStallOption: string };
    }
    const plain = memoryServer([]);
    assert.equal(plain.eventStreamWriteStallMs, 5_000);
    const stallOf = (server: unknown, type: string): number =>
      (server as Staller)._stallOf(type).writeStallMs;
    // The warning of a cut stream names the option that acted.
    const optionOf = (type: string): string =>
      (plain as unknown as Staller)._stallOf(type).writeStallOption;
    assert.equal(optionOf('text/event-stream'), 'eventStreamWriteStallMs');
    assert.equal(optionOf('application/x-ndjson'), 'streamWriteStallMs');
    assert.equal(stallOf(plain, 'text/event-stream; charset=utf-8'), 5_000);
    assert.equal(stallOf(plain, 'application/x-ndjson'), 60_000);
    const cases: [Record<string, number>, number][] = [
      [{ streamWriteStallMs: 1_000 }, 1_000],
      [{ streamWriteStallMs: 0 }, 5_000],
      [{ eventStreamWriteStallMs: 0 }, 60_000],
      [{ eventStreamWriteStallMs: 0, streamWriteStallMs: 0 }, 0],
    ];
    for (const [http, expected] of cases) {
      httpServer.$testReset();
      provider.$testClear('http-server');
      assert.equal(
        stallOf(MemoryHttpProvider.create().http(http).attach(), 'text/event-stream'),
        expected,
      );
    }
    provider.$testClear('http-server');
    assert.equal(
      thrown(() => MemoryHttpProvider.create().http({ eventStreamWriteStallMs: -1 }).attach()).code,
      'leyyo.http.stream-write-stall',
    );
    config.load({
      sources: [testTool.source({ SERVER_EVENT_STREAM_WRITE_STALL_MS: '2000' }, 'env')],
    });
    httpServer.$testReset();
    provider.$testClear('http-server');
    assert.equal(stallOf(memoryServer([]), 'text/event-stream'), 2_000);
  });

  test('[server-t568] an event stream is read ahead; a reader past the queued bytes is cut before its stall limit', async () => {
    const stuck = new Writable({
      highWaterMark: 16,
      write() {
        // Never done: the client reads nothing.
      },
    });
    let produced = 0;
    // A shared ticker: it never waits for its reader.
    async function* ticker(): AsyncGenerator<string> {
      for (;;) {
        await testTool.settle(0);
        produced += 1;
        yield `data: ${'x'.repeat(100)}\n\n`;
      }
    }
    const stop = vi.fn();
    const iterator = guardStall(
      {
        format: 'sse',
        contentType: 'text/event-stream; charset=utf-8',
        chunks: ticker(),
        stop,
        writeStallMs: 60_000,
        maxQueuedBytes: 1_000,
      },
      stuck,
    )[Symbol.asyncIterator]();
    const first = await iterator.next();
    assert.equal(first.done, false);
    stuck.write(first.value);
    await vi.waitFor(() => {
      assert.equal(stuck.destroyed, true);
    });
    assert.equal(stop.mock.calls.length, 1);
    // Cut at about 1000 bytes (a few events), long before the stall limit; nothing is read after.
    const atCut = produced;
    assert.ok(atCut < 20, `read ${String(atCut)} events`);
    await testTool.settle(10);
    assert.ok(produced <= atCut + 1);
    assert.equal((await iterator.next()).done, true);
  });

  test('[server-t569] a reader that keeps up gets every event in order, then the error of the source', async () => {
    const target = new Writable({
      write(_chunk, _encoding, callback) {
        callback();
      },
    });
    async function* failing(): AsyncGenerator<string> {
      yield 'a';
      await testTool.settle(0);
      yield 'b';
      yield 'c';
      throw new BaseError('broken source');
    }
    const iterator = guardStall(
      {
        format: 'sse',
        contentType: 'text/event-stream',
        chunks: failing(),
        writeStallMs: 60_000,
        maxQueuedBytes: 1_000,
      },
      target,
    )[Symbol.asyncIterator]();
    const seen: unknown[] = [];
    for (let index = 0; index < 3; index += 1) {
      seen.push((await iterator.next()).value);
    }
    assert.deepEqual(seen, ['a', 'b', 'c']);
    await assert.rejects(iterator.next(), /broken source/);
    assert.equal(target.destroyed, false);
  });

  test('[server-t570] the queued bytes are for event streams of a push source only: 1 MiB by default, the setup and SERVER_EVENT_STREAM_MAX_QUEUED_BYTES', () => {
    interface Queuer {
      _queueOf(stream: { contentType: string; isPush?: boolean }): { maxQueuedBytes?: number };
    }
    const queueOf = (server: unknown, type: string, isPush = true): number | undefined =>
      (server as Queuer)._queueOf({ contentType: type, isPush }).maxQueuedBytes;
    const plain = memoryServer([]);
    assert.equal(queueOf(plain, 'text/event-stream; charset=utf-8'), 1_048_576);
    // A pull source keeps its backpressure (server-572).
    assert.equal(queueOf(plain, 'text/event-stream; charset=utf-8', false), undefined);
    assert.equal(queueOf(plain, 'application/x-ndjson'), undefined);
    httpServer.$testReset();
    provider.$testClear('http-server');
    assert.equal(
      queueOf(
        MemoryHttpProvider.create().http({ eventStreamMaxQueuedBytes: 0 }).attach(),
        'text/event-stream',
      ),
      0,
    );
    provider.$testClear('http-server');
    assert.equal(
      thrown(() => MemoryHttpProvider.create().http({ eventStreamMaxQueuedBytes: 1.5 }).attach())
        .code,
      'leyyo.http.event-stream-queue',
    );
    config.load({
      sources: [testTool.source({ SERVER_EVENT_STREAM_MAX_QUEUED_BYTES: '4096' }, 'env')],
    });
    httpServer.$testReset();
    provider.$testClear('http-server');
    assert.equal(queueOf(memoryServer([]), 'text/event-stream'), 4_096);
  });

  test('[server-t572] only a route of @EventStream({ source: push }) marks its stream to be read ahead', async () => {
    memoryServer([FeedController], null);
    // The route's own answer, before a function platform would buffer it (`dispatch`).
    interface Routed {
      _router: {
        match(
          method: string,
          path: string,
        ): { route: { handle(request: object): Promise<HttpReply> } } | undefined;
      };
    }
    const replyOf = async (path: string): Promise<HttpReply> => {
      const found = (httpServer as unknown as Routed)._router.match('GET', path);
      assert.ok(found !== undefined);
      return found.route.handle({
        method: 'GET',
        path,
        params: {},
        query: {},
        headers: {},
        body: undefined,
        files: {},
      });
    };
    const pull = await replyOf('/feeds/endless');
    const push = await replyOf('/feeds/ticker');
    try {
      assert.equal(pull.stream?.format, 'sse');
      assert.equal(pull.stream.isPush, undefined);
      assert.equal(push.stream?.isPush, true);
    } finally {
      pull.stream?.stop?.();
      push.stream?.stop?.();
    }
  });

  test('[server-t573] a pull source is never read ahead: a reader that pauses gets every event, the source made only what was asked', async () => {
    const target = new Writable({
      write(_chunk, _encoding, callback) {
        callback();
      },
    });
    let produced = 0;
    async function* pull(): AsyncGenerator<string> {
      for (;;) {
        produced += 1;
        yield `data: ${String(produced)}\n\n`;
        await testTool.settle(0);
      }
    }
    // What the provider gives a pull source: a stall limit, no queue.
    const iterator = guardStall(
      { format: 'sse', contentType: 'text/event-stream', chunks: pull(), writeStallMs: 60_000 },
      target,
    )[Symbol.asyncIterator]();
    const seen: unknown[] = [];
    for (let index = 0; index < 3; index += 1) {
      seen.push((await iterator.next()).value);
    }
    // The reader pauses; the source waits for it.
    await testTool.settle(20);
    assert.equal(produced, 3);
    seen.push((await iterator.next()).value);
    testMatch.same(seen, ['data: 1\n\n', 'data: 2\n\n', 'data: 3\n\n', 'data: 4\n\n']);
    await iterator.return?.();
  });

  test('[server-t574] the warning of a push reader that read nothing says how many bytes were queued', async () => {
    const lines = logger.$testCapture();
    const stuck = new Writable({
      highWaterMark: 16,
      write() {
        // Never done: the client reads nothing.
      },
    });
    async function* ticker(): AsyncGenerator<string> {
      for (;;) {
        await testTool.settle(0);
        yield 'data: x\n\n';
      }
    }
    const iterator = guardStall(
      {
        format: 'sse',
        contentType: 'text/event-stream',
        chunks: ticker(),
        writeStallMs: 30,
        writeStallOption: 'eventStreamWriteStallMs',
        maxQueuedBytes: 1_000_000,
      },
      stuck,
    )[Symbol.asyncIterator]();
    const first = await iterator.next();
    stuck.write(first.value);
    await vi.waitFor(() => {
      assert.equal(stuck.destroyed, true);
    });
    const warning = lines.find(
      (l) => l.message === 'a stream was stopped, its client read nothing',
    );
    assert.equal(warning?.fields?.['eventStreamWriteStallMs'], 30);
    assert.ok(Number(warning.fields['queuedBytes']) > 0);
  });

  test('[server-t576] the stall warning of an event stream names its source and, without a bound, where the events wait', async () => {
    async function warningOf(
      isPush: boolean,
      maxQueuedBytes: number,
      route = 'GET /ticks',
    ): Promise<Readonly<Record<string, unknown>> | undefined> {
      const lines = logger.$testCapture();
      const stuck = new Writable({
        highWaterMark: 16,
        write() {
          // Never done: the client reads nothing.
        },
      });
      async function* ticker(): AsyncGenerator<string> {
        for (;;) {
          await testTool.settle(0);
          yield 'data: x\n\n';
        }
      }
      const iterator = guardStall(
        {
          format: 'sse',
          contentType: 'text/event-stream',
          chunks: ticker(),
          writeStallMs: 30,
          writeStallOption: 'eventStreamWriteStallMs',
          isPush,
          maxQueuedBytes,
          route,
        },
        stuck,
      )[Symbol.asyncIterator]();
      const first = await iterator.next();
      stuck.write(first.value);
      await vi.waitFor(() => {
        assert.equal(stuck.destroyed, true);
      });
      return lines.find((l) => l.message === 'a stream was stopped, its client read nothing')
        ?.fields;
    }
    // The pull hint is logged once per route: a second stall of a route has none, another route
    // that forgot `source: 'push'` is told too.
    const pulls = [
      await warningOf(false, 0, 'GET /t576-a'),
      await warningOf(false, 0, 'GET /t576-a'),
      await warningOf(false, 0, 'GET /t576-b'),
    ];
    testMatch.same(
      pulls.map((w) => w?.['eventSource']),
      ['pull', 'pull', 'pull'],
    );
    assert.match(String(pulls[0]?.['hint']), /source: "push"/);
    assert.equal(pulls[1]?.['hint'], undefined);
    assert.match(String(pulls[2]?.['hint']), /source: "push"/);
    const unbounded = await warningOf(true, 0);
    assert.equal(unbounded?.['eventSource'], 'push');
    assert.match(String(unbounded['hint']), /SERVER_EVENT_STREAM_MAX_QUEUED_BYTES/);
    const bounded = await warningOf(true, 1_000_000);
    assert.equal(bounded?.['eventSource'], 'push');
    assert.equal(bounded['hint'], undefined);
  });

  test('[server-t235] a stop that throws at a stall is logged; the stream is cut all the same', async () => {
    const stuck = new Writable({
      write() {
        // Never done: the client reads nothing.
      },
    });
    async function* endless(): AsyncGenerator<string> {
      for (;;) {
        await testTool.settle(0);
        yield 'x';
      }
    }
    const iterator = guardStall(
      {
        format: 'ndjson',
        contentType: 'application/x-ndjson',
        chunks: endless(),
        stop: () => {
          throw new BaseError('a broken stop');
        },
        writeStallMs: 20,
      },
      stuck,
    )[Symbol.asyncIterator]();
    assert.equal((await iterator.next()).done, false);
    await vi.waitFor(() => {
      assert.equal(stuck.destroyed, true);
    });
  });
});

describe('the origin of an upgrade', () => {
  test('[server-t236] a listed origin, the origin of the upgrade itself, or no browser at all', () => {
    const listed = new Set(['https://app.velo.example']);
    assert.equal(
      originCheck.isAllowed('https://app.velo.example', 'api.velo.example', listed),
      true,
    );
    assert.equal(originCheck.isAllowed('https://evil.example', 'api.velo.example', listed), false);
    assert.equal(
      originCheck.isAllowed('https://api.velo.example', 'api.velo.example:443', undefined),
      true,
    );
    assert.equal(
      originCheck.isAllowed('https://evil.example', 'api.velo.example', undefined),
      false,
    );
    assert.equal(originCheck.isAllowed('not a url', 'api.velo.example', undefined), false);
    assert.equal(originCheck.isAllowed(undefined, undefined, listed), true);
    assert.equal(originCheck.isAllowed('https://api.velo.example', undefined, undefined), false);
  });
});

describe('headers of an error', () => {
  test('[server-t340] the headers an error asks for reach its answer', async () => {
    const memory = MemoryHttpProvider.create().attach();
    @Controller({ path: '/guarded' })
    class GuardedController {
      @Get('/')
      @NoInput()
      @Output('string')
      read(): string {
        throw errorHeaders.set(new UnauthorizedError(), {
          'WWW-Authenticate': 'Bearer realm="api"',
        });
      }
    }
    httpServer.mount({ controllers: [GuardedController] });
    const reply = await memory.inject({ method: 'GET', path: '/guarded' });
    assert.equal(reply.status, 401);
    assert.equal(
      reply.headers['www-authenticate'] ?? reply.headers['WWW-Authenticate'],
      'Bearer realm="api"',
    );
  });

  test('[server-t470] the headers an error asks for are never part of its body', async () => {
    const memory = MemoryHttpProvider.create().attach();
    @Controller({ path: '/locked-out' })
    class LockedOutController {
      @Get('/')
      @NoInput()
      @Output('string')
      read(): string {
        throw errorHeaders.set(new UnauthorizedError(), {
          'WWW-Authenticate': 'Bearer realm="api"',
          'Retry-After': '30',
        });
      }
    }
    httpServer.mount({ controllers: [LockedOutController] });
    const reply = await memory.inject({ method: 'GET', path: '/locked-out' });
    assert.equal(reply.status, 401);
    assert.equal(reply.headers['Retry-After'] ?? reply.headers['retry-after'], '30');
    const body = JSON.stringify(reply.body);
    assert.equal(body.includes('WWW-Authenticate'), false);
    assert.equal(body.includes('realm'), false);
    assert.equal(body.includes('Retry-After'), false);
  });
});

class RideDto {
  @Body()
  @Field('boolean')
  isElectric!: boolean;
  @Query()
  @Field('boolean | undefined')
  isDryRun?: boolean;
}

@Controller({ path: '/rides' })
class RideController {
  @Post()
  @Input(RideDto)
  @Output('unknown')
  create(input: RideDto): { isElectric: boolean; isDryRun: boolean | undefined } {
    return { isElectric: input.isElectric, isDryRun: input.isDryRun };
  }

  @Patch()
  @Input(RideDto)
  @Output('unknown')
  change(input: RideDto): { isElectric: boolean } {
    return { isElectric: input.isElectric };
  }

  @Get()
  @Input(RideDto)
  @Output('unknown')
  find(input: RideDto): { isElectric: boolean } {
    return { isElectric: input.isElectric };
  }
}

describe('a JSON body read strictly', () => {
  test('[server-t482] a JSON body refuses "yes" for a boolean, the query beside it still reads it', async () => {
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [RideController] });
    const strict = await memory.inject({
      method: 'POST',
      path: '/rides',
      headers: { 'Content-Type': 'application/json' },
      body: { isElectric: 'yes' },
    });
    assert.equal(strict.status, 422);
    const lenient = await memory.inject({
      method: 'POST',
      path: '/rides?isDryRun=yes',
      headers: { 'Content-Type': 'application/json' },
      body: { isElectric: true },
    });
    assert.equal(lenient.status, 201);
    testMatch.same(lenient.body, { isElectric: true, isDryRun: true });
  });
});

describe('the write of an input', () => {
  test('[server-t483] a POST creates and a PATCH changes; a GET writes nothing', async () => {
    const writes: string[] = [];
    fieldGuard.use({
      viewerOf: () => () => true,
      mayHide: () => false,
      authorizeInput: (cls, _input, write) => {
        writes.push(`${cls.name} ${write}`);
      },
    });
    onTestFinished(() => {
      fieldGuard.$testReset();
    });
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [RideController] });
    const json = { 'Content-Type': 'application/json' };
    await memory.inject({
      method: 'POST',
      path: '/rides',
      headers: json,
      body: { isElectric: true },
    });
    await memory.inject({
      method: 'PATCH',
      path: '/rides',
      headers: json,
      body: { isElectric: false },
    });
    await memory.inject({ method: 'GET', path: '/rides?isElectric=true' });
    testMatch.same(writes, ['RideDto create', 'RideDto change']);
  });
});

/** A controller that counts the instances made of it. */
function warmController(): { cls: new () => object; made: () => number } {
  let made = 0;
  @Controller({ path: '/warm' })
  class WarmController {
    constructor() {
      made++;
    }
    @Get()
    @NoInput()
    @Output('string')
    read(): string {
      return 'warm';
    }
  }
  return { cls: WarmController, made: () => made };
}

describe('warming the routes up (server-537)', () => {
  test('[server-t586] SERVER_SHOULD_WARM_UP makes the controllers after listen, before a call', async () => {
    config.load({ sources: [testTool.source({ SERVER_SHOULD_WARM_UP: 'true' }, 'env')] });
    const warm = warmController();
    const memory = memoryServer([warm.cls]);
    assert.equal(httpServer.isWarm, true);
    await httpServer.listen();
    // Warming from listen until every route is made: the startup probe of app-infra waits.
    assert.equal(httpServer.isWarm, false);
    await testTool.settle(20);
    assert.equal(httpServer.isWarm, true);
    assert.equal(warm.made(), 1);
    const reply = await memory.inject({ method: 'GET', path: '/orders-api/warm' });
    assert.equal(reply.status, 200);
    assert.equal(warm.made(), 1);
  });

  test('[server-t779] the warm-up formats a date first, so the first call that shows one does not load the time zones', async () => {
    const Original = Intl.DateTimeFormat;
    const zones: (string | undefined)[] = [];
    // A counting stand-in: what the warm-up asks of Intl, then the real formatter.
    const Counting = function (locales?: string | string[], options?: Intl.DateTimeFormatOptions) {
      zones.push(options?.timeZone);
      return new Original(locales, options);
    } as unknown as typeof Intl.DateTimeFormat;
    Intl.DateTimeFormat = Counting;
    try {
      config.load({ sources: [testTool.source({ SERVER_SHOULD_WARM_UP: 'true' }, 'env')] });
      memoryServer([warmController().cls]);
      await httpServer.listen();
      await testTool.settle(20);
      testMatch.same(zones, ['UTC']);
    } finally {
      Intl.DateTimeFormat = Original;
    }
  });

  test('[server-t724] without SERVER_SHOULD_WARM_UP production warms up, development and test do not, false turns it off', async () => {
    const made: Record<string, number> = {};
    for (const [name, values] of [
      ['production', { DEPLOY_ENV: 'production' }],
      ['staging', { DEPLOY_ENV: 'staging' }],
      ['development', { DEPLOY_ENV: 'development' }],
      ['test', { DEPLOY_ENV: 'test' }],
      ['off', { DEPLOY_ENV: 'production', SERVER_SHOULD_WARM_UP: 'false' }],
    ] as const) {
      config.load({ sources: [testTool.source(values, 'env')] });
      const warm = warmController();
      memoryServer([warm.cls]);
      await httpServer.listen();
      await testTool.settle(20);
      made[name] = warm.made();
      httpServer.$testReset();
      provider.$testClear('http-server');
      config.$testReset();
    }
    testMatch.same(made, { production: 1, staging: 1, development: 0, test: 0, off: 0 });
  });

  test('[server-t587] without SERVER_SHOULD_WARM_UP the first call makes the controller', async () => {
    const warm = warmController();
    const memory = memoryServer([warm.cls]);
    await httpServer.listen();
    assert.equal(httpServer.isWarm, true);
    await testTool.settle(20);
    assert.equal(warm.made(), 0);
    await memory.inject({ method: 'GET', path: '/orders-api/warm' });
    assert.equal(warm.made(), 1);
  });
});
