import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  DeveloperWarning,
  ConflictError,
  config,
  defineCheck,
  developerTodos,
  developerWarnings,
  ENTITY_TAG,
  Field,
  Fqn,
  Input,
  Output,
  pipeline,
  provider,
  registry,
  Suppress,
  UnauthorizedError,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { Body, Get, HttpList, Path, Post, Query, Status } from '@leyyo/common-http';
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
  @Path()
  @Field('leyyo.core.Integer')
  bikeId!: number;
}

class CategoryDto {
  @Path()
  @Field('leyyo.core.PlainText')
  category!: string;
}

class BikeDto {
  @Field('leyyo.core.Integer')
  id!: number;
}

describe('route order', () => {
  const route = (path: string): HttpProviderRoute => ({
    method: 'GET',
    path,
    handle: () => Promise.resolve({ status: 200, headers: {}, body: path }),
  });

  test('[server-t255] a fixed part wins over a :param at the same place, whichever was added first', () => {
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

  test('[server-t256] compareRoutePaths compares part by part from the left; one shape keeps its order', () => {
    const sorted = ['/a/:x/c', '/:y/b/c', '/a/b/:z', '/a/b/c'].sort(compareRoutePaths);
    testMatch.same(sorted, ['/a/b/c', '/a/b/:z', '/a/:x/c', '/:y/b/c']);
    assert.equal(compareRoutePaths('/bikes/:id', '/bikes/:slug/'), 0);
  });
});

describe('routes no order resolves', () => {
  test('[server-t257] one method and one shape with other names is ambiguous; the first answers, the second is closed', async () => {
    const warned = warnings();
    const memory = MemoryHttpProvider.create().attach();
    @Controller({ path: '/bikes' })
    class BikeByIdController {
      @Get('/:bikeId')
      @Input(BikeIdDto)
      @Output('string')
      one(input: BikeIdDto): string {
        return `id ${String(input.bikeId)}`;
      }
    }
    class SlugDto {
      @Path()
      @Field('leyyo.core.PlainText')
      slug!: string;
    }
    @Controller({ path: '/bikes' })
    class BikeBySlugController {
      @Get('/:slug')
      @Input(SlugDto)
      @Output('string')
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

  test('[server-t258] a controller route of the shape of an added route is never reached, and the other way round', () => {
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
      @Output('string')
      run(): string {
        return 'x';
      }

      @Get('/:schema')
      @Output('string')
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

describe('routes that cannot work', () => {
  class RepeatedDto {
    @Path()
    @Field('leyyo.core.Integer')
    id!: number;
  }

  class ShopDto {
    @Path()
    @Field('leyyo.core.Integer')
    branchId!: number;
    @Field('leyyo.core.Integer')
    id!: number;
  }

  class SearchDto {
    @Body()
    @Field('leyyo.core.PlainText')
    text!: string;
  }

  class QueryIdDto {
    @Query()
    @Field('leyyo.core.Integer')
    bikeId!: number;
  }

  @Controller({ path: '/velo' })
  class BrokenController {
    @Get('/branches/:branchId/bikes/:categoryId')
    @Input(ShopDto)
    @Output('string')
    unread(): string {
      return 'x';
    }

    @Get('/users/:id/orders/:id')
    @Input(RepeatedDto)
    @Output('string')
    repeated(): string {
      return 'x';
    }

    @Get('/search')
    @Input(SearchDto)
    @Output('string')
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
    @Output('string')
    stock(): string {
      return 'x';
    }

    @Get('/categories/:category')
    @Input(CategoryDto)
    @Output('string')
    fine(input: CategoryDto): string {
      return input.category;
    }
  }

  test('[server-t585] the warnings of one mount read one stack for their where', () => {
    const warned = warnings();
    const stacks = vi.spyOn(Error, 'captureStackTrace');
    onTestFinished(() => {
      stacks.mockRestore();
    });
    MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [BrokenController] });
    const ofWarnings = stacks.mock.calls.filter((c) => c[1] === DeveloperWarning);
    assert.ok(warned().length > 1);
    assert.equal(ofWarnings.length, 1);
    // The first found it in the stack; the others carry it.
    const places = new Set(
      warned()
        .slice(1)
        .map((w) => w.params['where']),
    );
    assert.equal(places.size, 1);
    assert.match(String([...places][0]), /route-checks\.test\.ts:\d+$/);
  });

  test('[server-t259] each problem is a warning; its route answers a developer error, the others run', async () => {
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
    // Each mistake is one entry of .TODO.md (on a developer machine only): its warning, which
    // names the error the route answers; the error itself is never written at start (common-1869).
    const entries = written.mock.calls.map((c) => c[0] as { key?: string; code?: string });
    testMatch.same(
      entries.filter((e) => e.code !== undefined && e.key === undefined),
      [],
    );
    // A warning may be handed over twice (its line and its sink); the file keeps it once.
    testMatch.same(
      [...new Set(entries.map((e) => e.key))].filter((k) => k !== 'leyyo.server.route.unsecured'),
      [...new Set(keysOf(warned()))],
    );
    testMatch.like(warned()[0]?.params, { error: 'leyyo.http.unread-path-param' });
    for (const path of [
      '/velo/branches/1/bikes/2',
      '/velo/users/1/orders/2',
      '/velo/search',
      '/velo/stock/3',
    ]) {
      testMatch.like(await memory.inject({ method: 'GET', path }), {
        status: 500,
        body: { name: 'leyyo.core.InternalError' },
      });
    }
    assert.equal((await memory.inject({ method: 'POST', path: '/velo/bikes/3/sold' })).status, 500);
    testMatch.like(await memory.inject({ method: 'GET', path: '/velo/categories/gravel' }), {
      status: 200,
      body: 'gravel',
    });
  });

  test('[server-t260] @Suppress silences the warning and keeps the route open', async () => {
    const warned = warnings();
    const memory = MemoryHttpProvider.create().attach();
    @Controller({ path: '/legacy' })
    class LegacyController {
      @Get('/search')
      @Input(SearchDto)
      @Suppress('leyyo.server.route.body.unsent', 'the old mobile app sends a body with GET')
      @Output('string')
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
  test('[server-t601] advice on a path or a plain list is a warning and the route runs as usual', async () => {
    const warned = warnings();
    const memory = MemoryHttpProvider.create().http({ contextPath: 'api' }).attach();
    @Controller({ path: '/api' })
    class AdviceController {
      @Get('/getUsers/:userId/user_profile')
      @Output('string')
      camel(): string {
        return 'camel';
      }

      @Get('/bikes')
      @Output('string[]')
      list(): string[] {
        return ['a'];
      }

      @Post('/bikes')
      @Output('string[]')
      create(): string[] {
        return ['a'];
      }
    }
    httpServer.mount({ controllers: [AdviceController] });
    const of = (key: string) => warned().filter((w) => w.key === key);
    testMatch.like(of('leyyo.server.route.path.case'), [
      { params: { parts: ['getUsers', 'user_profile'], target: 'AdviceController.camel' } },
    ]);
    assert.match(
      String(of('leyyo.server.route.path.case')[0]?.params['fix']),
      /get-users, user-profile/,
    );
    // The context path and the controller both say /api: every route of it.
    assert.equal(of('leyyo.server.route.path.repeated').length, 3);
    testMatch.like(of('leyyo.server.route.path.repeated')[0], { params: { parts: ['api'] } });
    // Only the GET: a POST may answer what it made.
    testMatch.like(of('leyyo.server.route.output.list'), [
      { params: { route: 'GET /api/api/bikes', target: 'AdviceController.list' } },
    ]);
    testMatch.like(await memory.inject({ method: 'GET', path: '/api/api/bikes' }), {
      status: 200,
      body: ['a'],
    });
    testMatch.like(
      await memory.inject({ method: 'GET', path: '/api/api/getUsers/7/user_profile' }),
      { status: 200, body: 'camel' },
    );
  });

  test('[server-t643] an answer type that is or holds an entity is a warning and the route runs as usual', async () => {
    const warned = warnings();
    const memory = MemoryHttpProvider.create().attach();
    // A class decorator tagged as `@Entity` of `@leyyo/entity` tags its own.
    const entityDef = registry.define({
      fqn: 'velo.test.Entity',
      targets: ['class'],
      tags: [ENTITY_TAG],
    });
    const Entity = entityDef.factory(() => entityDef.decorate(undefined));
    @Entity()
    @Fqn('velo.test.BikeRecord')
    class BikeRecord {
      @Field('string')
      name!: string;
      @Field('string')
      secret!: string;
    }
    @Fqn('velo.test.BikeView')
    class BikeView {
      @Field('string')
      name!: string;
    }
    @Controller({ path: '/bikes' })
    class EntityAnswerController {
      @Get('/:id')
      @Output(BikeRecord)
      one(): BikeRecord {
        return Object.assign(new BikeRecord(), { name: 'Velo', secret: 's' });
      }

      @Get('/')
      @Output(HttpList.type(BikeRecord))
      list(): HttpList<BikeRecord> {
        return { items: [], pagination: {} };
      }

      @Post('/')
      @Output(BikeView)
      create(): BikeView {
        return Object.assign(new BikeView(), { name: 'Velo' });
      }
    }
    httpServer.mount({ controllers: [EntityAnswerController] });
    testMatch.like(
      warned().filter((w) => w.key === 'leyyo.server.route.output.entity'),
      [
        { params: { entities: ['velo.test.BikeRecord'], target: 'EntityAnswerController.one' } },
        { params: { entities: ['velo.test.BikeRecord'], target: 'EntityAnswerController.list' } },
      ],
    );
    assert.equal(warned().filter((w) => w.key === 'leyyo.server.route.output.entity').length, 2);
    testMatch.like(await memory.inject({ method: 'GET', path: '/bikes/7' }), {
      status: 200,
      body: { name: 'Velo' },
    });
  });

  test('[server-t602] two paths that differ only in case are warned of once, and both run', async () => {
    const warned = warnings();
    const memory = MemoryHttpProvider.create().attach();
    @Controller({ path: '/twins' })
    class TwinController {
      @Get('/reports')
      @Output('string')
      lower(): string {
        return 'lower';
      }

      @Get('/Reports')
      @Output('string')
      upper(): string {
        return 'upper';
      }

      @Post('/reports')
      @Output('string')
      other(): string {
        return 'post';
      }
    }
    httpServer.mount({ controllers: [TwinController] });
    testMatch.like(
      warned().filter((w) => w.key === 'leyyo.server.route.path.twin'),
      [{ params: { route: 'GET /twins/Reports', other: 'GET /twins/reports' } }],
    );
    testMatch.like(await memory.inject({ method: 'GET', path: '/twins/reports' }), {
      body: 'lower',
    });
    testMatch.like(await memory.inject({ method: 'GET', path: '/twins/Reports' }), {
      body: 'upper',
    });
  });

  test('[server-t332] a 204 route with an input declares that it returns nothing and stays open', async () => {
    const warned = warnings();
    const memory = MemoryHttpProvider.create().attach();
    @Controller({ path: '/returns' })
    class ReturnController {
      @Post('/bikes/:bikeId')
      @Input(BikeIdDto)
      @Output('undefined')
      @Status(204)
      take(): void {
        return undefined;
      }
    }
    httpServer.mount({ controllers: [ReturnController] });
    assert.ok(!keysOf(warned()).includes('leyyo.server.route.output.dropped'));
    assert.equal((await memory.inject({ method: 'POST', path: '/returns/bikes/3' })).status, 204);
  });

  test('[server-t323] a :param that is not a whole part of the path is warned of and its route closed', async () => {
    const warned = warnings();
    const memory = MemoryHttpProvider.create().attach();
    @Controller({ path: '/files' })
    class FileController {
      @Get('/:name.pdf')
      @Output('string')
      pdf(): string {
        return 'pdf';
      }

      @Get('/range/:from-:to')
      @Output('string')
      range(): string {
        return 'range';
      }

      @Get('/names/:fileName')
      @Output('string')
      file(): string {
        return 'file';
      }
    }
    httpServer.mount({ controllers: [FileController] });
    const partial = warned().filter((w) => w.key === 'leyyo.server.route.param.partial');
    testMatch.same(
      partial.map((w) => w.params['parts']),
      [[':name.pdf'], [':from-:to']],
    );
    testMatch.like(await memory.inject({ method: 'GET', path: '/files/range/1-2' }), {
      status: 500,
    });
    testMatch.like(await memory.inject({ method: 'GET', path: '/files/names/report.pdf' }), {
      status: 200,
      body: 'file',
    });
  });
});

describe('routes without security', () => {
  @Controller({ path: '/shop' })
  class ShopController {
    @Get('/open')
    @Output('string')
    open(): string {
      return 'open';
    }

    @Get('/secured')
    @Secured()
    @Output('string')
    secured(): string {
      return 'secured';
    }

    @Get('/public')
    @Open()
    @Output('string')
    public(): string {
      return 'public';
    }
  }

  @Controller({ path: '/stock' })
  @Open()
  class StockController {
    @Get()
    @Output('string')
    list(): string {
      return 'stock';
    }
  }

  /** A class of the application that has a name of Leyyo. */
  @Controller({ path: '/leyyo/probe' })
  @Fqn('leyyo.probe.ProbeController')
  class ProbeController {
    @Get()
    @Output('string')
    probe(): string {
      return 'ok';
    }
  }

  const mount = (): MemoryHttpProvider => {
    const memory = MemoryHttpProvider.create().attach();
    httpServer.mount({
      controllers: [ShopController, StockController, ProbeController],
    });
    return memory;
  };

  test('[server-t261] a route with neither security nor @Public is warned of; outside production and staging it runs', async () => {
    const warned = warnings();
    const memory = mount();
    const unsecured = warned().filter((w) => w.key === 'leyyo.server.route.unsecured');
    testMatch.same(
      unsecured.map((w) => w.params['target']),
      ['ShopController.open', 'ProbeController.probe'],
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
      // An open route writes no error to .TODO.md: its warning is the entry (common-1869).
      assert.ok(written.mock.calls.every((c) => (c[0] as { key?: string }).key !== undefined));
    }
  });

  test('[server-t783] a route that only the app secures is told of when the grants are loaded and nothing asks for one; a rule of the route, the class or the app says it', async () => {
    const appRule = (name: string, tag: string) =>
      defineCheck({
        fqn: `velo.test.${name}`,
        contexts: ['http'],
        tags: ['security', tag],
        failure: ConflictError,
        defaultCallback: () => true,
      });
    const authenticate = appRule('AppAuthenticate', 'authenticates');
    const loadGrants = appRule('AppLoadGrants', 'loads-grants');
    const checkToken = appRule('AppCheckToken', 'checks-token');
    const Authenticated = authenticate.factory(() => authenticate.decorate(undefined));
    @Controller({ path: '/staff' })
    @Fqn('acme.staff.StaffController')
    class StaffController {
      @Get('/new')
      @Output('string')
      added(): string {
        return 'new';
      }
      @Get('/me')
      @Authenticated()
      @Output('string')
      me(): string {
        return 'me';
      }
      @Get('/payroll')
      @Secured()
      @Output('string')
      payroll(): string {
        return 'payroll';
      }
      @Get('/hours')
      @Open()
      @Output('string')
      hours(): string {
        return 'hours';
      }
    }
    const warned = warnings();
    const toldWith = async (add: () => void): Promise<unknown[]> => {
      const before = warned().length;
      httpServer.$testReset();
      provider.$testClear('http-server');
      add();
      try {
        const memory = MemoryHttpProvider.create().attach();
        httpServer.mount({ controllers: [StaffController] });
        assert.equal((await memory.inject({ method: 'GET', path: '/staff/new' })).status, 200);
      } finally {
        pipeline.$testReset();
      }
      return warned()
        .slice(before)
        .filter((w) => w.key === 'leyyo.server.route.unruled')
        .map((w) => w.params['target']);
    };
    testMatch.same(
      await toldWith(() => {
        pipeline.use(authenticate);
        pipeline.use(loadGrants);
        pipeline.use(checkToken);
      }),
      ['StaffController.added'],
    );
    // Without the grants loaded the application has no roles to ask for.
    testMatch.same(
      await toldWith(() => {
        pipeline.use(authenticate);
      }),
      [],
    );
    // A rule for the app that decides says it for every route.
    testMatch.same(
      await toldWith(() => {
        pipeline.use(authenticate);
        pipeline.use(loadGrants);
        pipeline.use(securedDef);
      }),
      [],
    );
  });

  test('[server-t738] a class named leyyo.* is checked as any other: its name opens nothing', async () => {
    const warned = warnings();
    mount();
    const targets = warned()
      .filter((w) => w.key === 'leyyo.server.route.unsecured')
      .map((w) => w.params['target']);
    testMatch.same(targets, ['ShopController.open', 'ProbeController.probe']);
    config.$testReset();
    httpServer.$testReset();
    provider.$testClear('http-server');
    config.load({ sources: [testTool.source({ DEPLOY_ENV: 'production' })] });
    const server = mount();
    const statusOf = async (path: string): Promise<number> =>
      (await server.inject({ method: 'GET', path })).status;
    assert.equal(await statusOf('/leyyo/probe'), 500);
  });

  test('[server-t765] a controller that states hasOwnSecurity is neither told of nor closed, wherever its file is; one that does not is', async () => {
    @Controller({ path: '/hooks', hasOwnSecurity: true })
    @Fqn('acme.hooks.HookController')
    class HookController {
      @Get()
      @Output('string')
      hook(): string {
        return 'hook';
      }
    }
    @Controller({ path: '/plain', hasOwnSecurity: false })
    @Fqn('acme.hooks.PlainController')
    class PlainController {
      @Get()
      @Output('string')
      plain(): string {
        return 'plain';
      }
    }
    config.$testReset();
    config.load({ sources: [testTool.source({ DEPLOY_ENV: 'production' })] });
    const warned = warnings();
    const server = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [HookController, PlainController] });
    assert.equal((await server.inject({ method: 'GET', path: '/hooks' })).status, 200);
    assert.equal((await server.inject({ method: 'GET', path: '/plain' })).status, 500);
    testMatch.same(
      warned()
        .filter((w) => /unsecured|origin/.test(w.key))
        .map((w) => w.params['target']),
      ['PlainController.plain'],
    );
  });

  test('[server-t766] hasOwnSecurity opens nothing: the app-wide security still refuses the call', async () => {
    @Controller({ path: '/hooks', hasOwnSecurity: true })
    class GuardedController {
      @Get()
      @Output('string')
      hook(): string {
        return 'hook';
      }
    }
    const guard = defineCheck({
      fqn: 'server-t766.Guard',
      contexts: ['http'],
      tags: ['security'],
      failure: UnauthorizedError,
      callback: () => false,
    });
    pipeline.use(guard);
    onTestFinished(() => {
      pipeline.$testReset();
    });
    const server = MemoryHttpProvider.create().attach();
    httpServer.mount({ controllers: [GuardedController] });
    assert.equal((await server.inject({ method: 'GET', path: '/hooks' })).status, 401);
  });

  test('[server-t485] a closed route answers in a context of its own: each call has its correlation id', async () => {
    config.$testReset();
    httpServer.$testReset();
    provider.$testClear('http-server');
    config.load({ sources: [testTool.source({ DEPLOY_ENV: 'production' })] });
    const server = mount();
    const first = await server.inject({ method: 'GET', path: '/shop/open' });
    const second = await server.inject({ method: 'GET', path: '/shop/open' });
    const idOf = (reply: { body: unknown }): unknown =>
      (reply.body as { correlation?: unknown }).correlation;
    assert.equal(typeof idOf(first), 'string');
    assert.notEqual(idOf(first), idOf(second));
  });

  test('[server-t262] in production and staging it is closed; SERVER_SHOULD_CLOSE_UNSECURED_ROUTES=false keeps it open', async () => {
    for (const env of [{ DEPLOY_ENV: 'production' }, { NODE_ENV: 'staging' }]) {
      config.$testReset();
      httpServer.$testReset();
      provider.$testClear('http-server');
      config.load({ sources: [testTool.source(env)] });
      const server = mount();
      testMatch.like(await server.inject({ method: 'GET', path: '/shop/open' }), {
        status: 500,
        body: { name: 'leyyo.core.InternalError' },
      });
      for (const [path, body] of [
        ['/shop/secured', 'secured'] as const,
        ['/shop/public', 'public'],
        ['/stock', 'stock'],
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
