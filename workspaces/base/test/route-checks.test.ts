import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  ConflictError,
  config,
  defineCheck,
  developerTodos,
  developerWarnings,
  Field,
  Fqn,
  Input,
  Output,
  provider,
  registry,
  Suppress,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { Body, Get, Path, Post, Query, Status } from '@leyyo/common-http';
import { BikeCategoryItems } from '@leyyo/test-velo';
import {
  compareRoutePaths,
  Controller,
  HttpRouter,
  httpServer,
  MemoryHttpProvider,
  type HttpProviderRoute,
} from '@leyyo/server';

afterEach(() => {
  config.$testReset();
  httpServer.$testReset();
  provider.$testClear('http-server');
});

/** The keys and params of the developer warnings from now on, until the test ends. */
const warnings = (): (() => { key: string; params: Record<string, unknown> }[]) => {
  const warned = vi.spyOn(developerWarnings, 'warn');
  onTestFinished(() => {
    warned.mockRestore();
  });
  return () => warned.mock.calls.map((c) => ({ key: c[0], params: c[2] ?? {} }));
};

/** The keys of the warnings, without those of routes without security. */
const keysOf = (list: readonly { key: string }[]): string[] =>
  list.map((w) => w.key).filter((k) => k !== 'leyyo.server.route.unsecured');

/** A security middleware as `@leyyo/security` tags its own: `security`. */
const securedDef = defineCheck({
  fqn: 'velo.test.Secured',
  contexts: ['http'],
  tags: ['security'],
  failure: ConflictError,
  defaultCallback: () => true,
});
const Secured = securedDef.factory(() => securedDef.decorate(undefined));

/** A decorator tagged `opens-security`, as `@Public` of `@leyyo/security` is. */
const openDef = registry.define({
  fqn: 'velo.test.Open',
  targets: ['class', 'method'],
  tags: ['security', 'opens-security'],
});
const Open = openDef.factory(() => openDef.decorate());

class BikeIdDto {
  @Path() @Field('leyyo.core.Integer') bikeId!: number;
}

class CategoryDto {
  @Path() @Field('leyyo.core.PlainText') category!: string;
}

class BikeDto {
  @Field('leyyo.core.Integer') id!: number;
}

describe('[11.1] route order', () => {
  const route = (path: string): HttpProviderRoute => ({
    method: 'GET',
    path,
    handle: () => Promise.resolve({ status: 200, headers: {}, body: path }),
  });

  test('[11.1.1] a fixed part wins over a :param at the same place, whichever was added first', () => {
    const router = new HttpRouter();
    for (const path of [
      '/categories/:category',
      '/categories/:category/bikes',
      '/categories/all',
      '/categories/all/:view',
      '/:area/bikes',
    ]) {
      router.add(route(path));
    }
    const found = (path: string): string | undefined => router.match('GET', path)?.route.path;
    for (const category of BikeCategoryItems) {
      assert.equal(found(`/categories/${category}`), '/categories/:category');
      testMatch.same(router.match('GET', `/categories/${category}`)?.params, { category });
    }
    assert.equal(found('/categories/all'), '/categories/all');
    assert.equal(found('/categories/all/'), '/categories/all');
    assert.equal(found('/categories/all/bikes'), '/categories/all/:view');
    assert.equal(found('/categories/gravel/bikes'), '/categories/:category/bikes');
    assert.equal(found('/workshop/bikes'), '/:area/bikes');
  });

  test('[11.1.2] compareRoutePaths compares part by part from the left; one shape keeps its order', () => {
    const sorted = ['/a/:x/c', '/:y/b/c', '/a/b/:z', '/a/b/c'].sort(compareRoutePaths);
    testMatch.same(sorted, ['/a/b/c', '/a/b/:z', '/a/:x/c', '/:y/b/c']);
    assert.equal(compareRoutePaths('/bikes/:id', '/bikes/:slug/'), 0);
  });
});

describe('[11.2] routes no order resolves', () => {
  test('[11.2.1] one method and one shape with other names is ambiguous; the first answers, the second is closed', async () => {
    const warned = warnings();
    const memory = MemoryHttpProvider.create().attach();
    @Controller({ path: '/bikes' })
    class BikeByIdController {
      @Get('/:bikeId')
      @Input(BikeIdDto)
      one(input: BikeIdDto): string {
        return `id ${String(input.bikeId)}`;
      }
    }
    class SlugDto {
      @Path() @Field('leyyo.core.PlainText') slug!: string;
    }
    @Controller({ path: '/bikes' })
    class BikeBySlugController {
      @Get('/:slug')
      @Input(SlugDto)
      one(input: SlugDto): string {
        return `slug ${input.slug}`;
      }
    }
    httpServer.mount({ controllers: [BikeByIdController, BikeBySlugController] });
    const ambiguous = warned().find((w) => w.key === 'leyyo.server.route.ambiguous');
    testMatch.like(ambiguous?.params, {
      routes: ['GET /bikes/:bikeId', 'GET /bikes/:slug'],
      targets: ['BikeByIdController.one', 'BikeBySlugController.one'],
      closed: 'BikeBySlugController.one',
    });
    testMatch.like(await memory.inject({ method: 'GET', path: '/bikes/7' }), {
      status: 200,
      body: 'id 7',
    });
    testMatch.same(httpServer.routes, [{ method: 'GET', path: '/bikes/:bikeId' }]);
  });

  test('[11.2.2] a controller route of the shape of an added route is never reached, and the other way round', () => {
    const warned = warnings();
    MemoryHttpProvider.create().attach();
    httpServer.addRoute({
      method: 'POST',
      path: '/graphql',
      handle: () => Promise.resolve({ status: 200, headers: {}, body: undefined }),
    });
    @Controller({ path: '/graphql' })
    class GraphqlController {
      @Post()
      run(): string {
        return 'x';
      }

      @Get('/:schema')
      schema(): string {
        return 'x';
      }
    }
    httpServer.mount({ controllers: [GraphqlController] });
    httpServer.addRoute({
      method: 'GET',
      path: '/graphql/:name',
      handle: () => Promise.resolve({ status: 200, headers: {}, body: undefined }),
    });
    testMatch.same(keysOf(warned()), [
      'leyyo.server.route.duplicate',
      'leyyo.server.route.ambiguous',
    ]);
    testMatch.same(httpServer.routes, [
      { method: 'GET', path: '/graphql/:schema' },
      { method: 'POST', path: '/graphql' },
    ]);
  });
});

describe('[11.3] routes that cannot work', () => {
  class RepeatedDto {
    @Path() @Field('leyyo.core.Integer') id!: number;
  }

  class ShopDto {
    @Path() @Field('leyyo.core.Integer') branchId!: number;
    @Field('leyyo.core.Integer') id!: number;
  }

  class SearchDto {
    @Body() @Field('leyyo.core.PlainText') text!: string;
  }

  class QueryIdDto {
    @Query() @Field('leyyo.core.Integer') bikeId!: number;
  }

  @Controller({ path: '/velo' })
  class BrokenController {
    @Get('/branches/:branchId/bikes/:categoryId')
    @Input(ShopDto)
    unread(): string {
      return 'x';
    }

    @Get('/users/:id/orders/:id')
    @Input(RepeatedDto)
    repeated(): string {
      return 'x';
    }

    @Get('/search')
    @Input(SearchDto)
    search(): string {
      return 'x';
    }

    @Post('/bikes/:bikeId/sold')
    @Input(BikeIdDto)
    @Output(BikeDto)
    @Status(204)
    sold(input: BikeIdDto): BikeDto {
      return { id: input.bikeId };
    }

    @Get('/stock/:bikeId')
    @Input(QueryIdDto)
    stock(): string {
      return 'x';
    }

    @Get('/categories/:category')
    @Input(CategoryDto)
    fine(input: CategoryDto): string {
      return input.category;
    }
  }

  test('[11.3.1] each problem is a warning; its route answers a developer error, the others run', async () => {
    const warned = warnings();
    const written = vi.spyOn(developerTodos, 'write');
    onTestFinished(() => {
      written.mockRestore();
    });
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [BrokenController] });
    testMatch.same(keysOf(warned()), [
      'leyyo.server.route.param.unread',
      'leyyo.server.route.param.repeated',
      'leyyo.server.route.body.unsent',
      'leyyo.server.route.output.dropped',
      'leyyo.server.route.param.unread',
    ]);
    testMatch.like(warned()[0]?.params, {
      route: 'GET /velo/branches/:branchId/bikes/:categoryId',
      params: ['categoryId'],
      target: 'BrokenController.unread',
    });
    // Written to .TODO.md (on a developer machine only), with the error the route answers.
    testMatch.same(
      written.mock.calls
        .map((c) => (c[0] as { code?: string }).code)
        .filter((c) => c !== 'leyyo.http.unsecured-route'),
      [
        'leyyo.http.unread-path-param',
        'leyyo.http.repeated-path-param',
        'leyyo.http.body-not-sent',
        'leyyo.http.no-content-output',
        'leyyo.http.unread-path-param',
      ],
    );
    for (const path of [
      '/velo/branches/1/bikes/2',
      '/velo/users/1/orders/2',
      '/velo/search',
      '/velo/stock/3',
    ]) {
      testMatch.like(await memory.inject({ method: 'GET', path }), {
        status: 500,
        body: { name: 'InternalError' },
      });
    }
    assert.equal((await memory.inject({ method: 'POST', path: '/velo/bikes/3/sold' })).status, 500);
    testMatch.like(await memory.inject({ method: 'GET', path: '/velo/categories/gravel' }), {
      status: 200,
      body: 'gravel',
    });
  });

  test('[11.3.2] @Suppress silences the warning and keeps the route open', async () => {
    const warned = warnings();
    const memory = MemoryHttpProvider.create().attach();
    @Controller({ path: '/legacy' })
    class LegacyController {
      @Get('/search')
      @Input(SearchDto)
      @Suppress('leyyo.server.route.body.unsent', 'the old mobile app sends a body with GET')
      search(input: SearchDto): string {
        return input.text;
      }
    }
    httpServer.mount({ controllers: [LegacyController] });
    assert.ok(keysOf(warned()).includes('leyyo.server.route.body.unsent'));
    testMatch.like(
      await memory.inject({ method: 'GET', path: '/legacy/search', body: { text: 'gravel' } }),
      { status: 200, body: 'gravel' },
    );
  });
});

describe('[11.4] routes without security', () => {
  @Controller({ path: '/shop' })
  class ShopController {
    @Get('/open')
    open(): string {
      return 'open';
    }

    @Get('/secured')
    @Secured()
    secured(): string {
      return 'secured';
    }

    @Get('/public')
    @Open()
    public(): string {
      return 'public';
    }
  }

  @Controller({ path: '/stock' })
  @Open()
  class StockController {
    @Get()
    list(): string {
      return 'stock';
    }
  }

  @Controller({ path: '/leyyo/probe' })
  @Fqn('leyyo.probe.ProbeController')
  class ProbeController {
    @Get()
    probe(): string {
      return 'ok';
    }
  }

  const mount = (): MemoryHttpProvider => {
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [ShopController, StockController, ProbeController] });
    return memory;
  };

  test('[11.4.1] a route with neither security nor @Public is warned of; outside production and staging it runs', async () => {
    const warned = warnings();
    const memory = mount();
    const unsecured = warned().filter((w) => w.key === 'leyyo.server.route.unsecured');
    testMatch.same(
      unsecured.map((w) => w.params['target']),
      ['ShopController.open'],
    );
    assert.equal((await memory.inject({ method: 'GET', path: '/shop/open' })).status, 200);
    const written = vi.spyOn(developerTodos, 'write').mockImplementation(() => undefined);
    onTestFinished(() => {
      written.mockRestore();
    });
    for (const env of [{ IS_LOCAL: 'true' }, { NODE_ENV: 'test' }, { DEPLOY_ENV: 'development' }]) {
      config.$testReset();
      httpServer.$testReset();
      provider.$testClear('http-server');
      config.load({ sources: [testTool.source(env)] });
      written.mockClear();
      assert.equal((await mount().inject({ method: 'GET', path: '/shop/open' })).status, 200);
      // Written to .TODO.md (only on a developer machine, where the real write does it).
      assert.equal(written.mock.calls.length, 1);
    }
  });

  test('[11.4.2] in production and staging it is closed; SERVER_SHOULD_CLOSE_UNSECURED_ROUTES=false keeps it open', async () => {
    for (const env of [{ DEPLOY_ENV: 'production' }, { NODE_ENV: 'staging' }]) {
      config.$testReset();
      httpServer.$testReset();
      provider.$testClear('http-server');
      config.load({ sources: [testTool.source(env)] });
      const server = mount();
      testMatch.like(await server.inject({ method: 'GET', path: '/shop/open' }), {
        status: 500,
        body: { name: 'InternalError' },
      });
      for (const [path, body] of [
        ['/shop/secured', 'secured'] as const,
        ['/shop/public', 'public'],
        ['/stock', 'stock'],
        ['/leyyo/probe', 'ok'],
      ]) {
        testMatch.like(await server.inject({ method: 'GET', path }), { status: 200, body });
      }
    }
    config.$testReset();
    httpServer.$testReset();
    provider.$testClear('http-server');
    config.load({
      sources: [
        testTool.source({
          DEPLOY_ENV: 'production',
          SERVER_SHOULD_CLOSE_UNSECURED_ROUTES: 'false',
        }),
      ],
    });
    assert.equal((await mount().inject({ method: 'GET', path: '/shop/open' })).status, 200);
  });
});
