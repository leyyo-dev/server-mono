import { afterEach, describe, expect, it } from 'vitest';
import {
  ConflictError,
  ErrorDef,
  Field,
  Input,
  NotFoundError,
  Output,
  provider,
  type DeveloperError,
} from '@leyyo/core';
import { Get, Post } from '@leyyo/common-http';
import {
  Controller,
  Download,
  httpMaintenance,
  httpServer,
  MemoryHttpProvider,
  Redirect,
} from '@leyyo/server';
import { TemplateMemory } from '@leyyo/template/testing';
import { httpRender, Render } from '@leyyo/server-render';

@ErrorDef({ message: 'Order {{orderId}} is locked' })
class OrderLockedError extends ConflictError {}

class OrderDto {
  @Field('text') title!: string;
}

@Controller({ path: '/orders' })
class OrderPages {
  @Get('/one')
  @Output(OrderDto)
  @Render('order-detail')
  one(): OrderDto {
    return { title: 'A & B', internal: 'x' } as OrderDto;
  }

  @Get('/own')
  @Output(OrderDto)
  @Render('order-detail', { error: 'own-error' })
  own(): OrderDto {
    throw new OrderLockedError({ orderId: 9 });
  }

  @Get('/locked')
  @Output(OrderDto)
  @Render('order-detail')
  locked(): OrderDto {
    throw new OrderLockedError({ orderId: 7 });
  }

  @Get('/odd')
  @Output(OrderDto)
  @Render('order-detail')
  odd(): OrderDto {
    throw new OrderLockedError({ orderId: '<b>&' });
  }

  @Get('/plain')
  @Output(OrderDto)
  @Render('order-detail', { error: false })
  plain(): OrderDto {
    throw new OrderLockedError({ orderId: 8 });
  }

  @Get('/text')
  @Output(OrderDto)
  @Render('order-detail')
  text(): OrderDto {
    return 'not a dto' as unknown as OrderDto;
  }

  @Get('/json')
  @Output(OrderDto)
  json(): OrderDto {
    return { title: 'J' };
  }
}

const TEMPLATES = {
  'order-detail': '<h1>{{data.title}}</h1>',
  error: '<h1>{{error.name}}</h1><p>{{error.message}}</p>',
  'own-error': '<p>own: {{error.name}}</p>',
  maintenance: '<p>{{error.params.reason}} until {{error.params.until}}</p>',
};

afterEach(() => {
  httpServer.$testReset();
  httpRender.$testReset();
  httpMaintenance.$testReset();
  provider.$testClear('http-server');
  provider.$testClear('template');
});

function pages(): MemoryHttpProvider {
  httpServer.$testReset();
  provider.$testClear('http-server');
  provider.$testClear('template');
  const memory = MemoryHttpProvider.create().attach();
  TemplateMemory.create().templates(TEMPLATES).attach();
  httpServer.mount({ controllers: [OrderPages] });
  return memory;
}

/** The developer error `fn` throws. */
function thrown(fn: () => unknown): DeveloperError {
  try {
    fn();
  } catch (e) {
    return e as DeveloperError;
  }
  throw new Error('nothing was thrown');
}

describe('[1.1] pages', () => {
  it('[1.1.1] the answer after @Output goes to the template under data, as HTML', async () => {
    const memory = pages();
    const reply = await memory.inject({ method: 'GET', path: '/orders/one' });
    expect([reply.status, reply.contentType, reply.body]).toEqual([
      200,
      'text/html; charset=utf-8',
      '<h1>A &amp; B</h1>',
    ]);
    const json = await memory.inject({ method: 'GET', path: '/orders/json' });
    expect(json.body).toEqual({ title: 'J' });
  });

  it('[1.1.2] an error is answered with the error page of the route or of the application; false is JSON', async () => {
    httpRender.configure({ error: 'error' });
    const memory = pages();
    const locked = await memory.inject({ method: 'GET', path: '/orders/locked' });
    expect([locked.status, locked.contentType, locked.body]).toEqual([
      409,
      'text/html; charset=utf-8',
      '<h1>OrderLockedError</h1><p>Order 7 is locked</p>',
    ]);
    const plain = await memory.inject({ method: 'GET', path: '/orders/plain' });
    expect([plain.status, (plain.body as { name: string }).name]).toEqual([
      409,
      'OrderLockedError',
    ]);
    const own = await memory.inject({ method: 'GET', path: '/orders/own' });
    expect([own.status, own.body]).toEqual([409, '<p>own: OrderLockedError</p>']);
  });

  it('[1.1.3] without an error page, or when it fails, the plain page of Leyyo answers', async () => {
    const memory = pages();
    const locked = await memory.inject({
      method: 'GET',
      path: '/orders/locked',
      headers: { 'correlation-id': 'c-1' },
    });
    expect([locked.status, locked.contentType]).toEqual([409, 'text/html; charset=utf-8']);
    const page = locked.body as string;
    expect(page).toContain('<title>409 OrderLockedError</title>');
    expect(page).toContain('<p>Order 7 is locked</p>');
    expect(page).toContain('<small>OrderLockedError · c-1 · 20');
    const odd = await memory.inject({ method: 'GET', path: '/orders/odd' });
    expect(odd.body).toContain('<p>Order &lt;b&gt;&amp; is locked</p>');
    httpRender.configure({ error: 'no-such-page' });
    const failed = await pages().inject({ method: 'GET', path: '/orders/locked' });
    expect([failed.status, failed.body]).toEqual([409, expect.stringContaining('<h1>409</h1>')]);
  });

  it('[1.1.4] a text answer cannot be shown; it is a developer error', async () => {
    const reply = await pages().inject({ method: 'GET', path: '/orders/text' });
    expect(reply.status).toBe(500);
  });
});

describe('[1.2] setup', () => {
  it('[1.2.1] @Render needs @Output and never goes with @Download', () => {
    @Controller({ path: '/a' })
    class NoOutput {
      @Get('/x')
      @Render('order-detail')
      x(): void {
        return undefined;
      }
    }
    @Controller({ path: '/b' })
    class WithDownload {
      @Get('/y')
      @Output(OrderDto)
      @Render('order-detail')
      @Download({ fileName: 'y.txt' })
      y(): OrderDto {
        return { title: 'y' };
      }
    }
    MemoryHttpProvider.create().attach();
    expect(thrown(() => httpServer.mount({ controllers: [NoOutput] })).code).toBe(
      'leyyo.http.render.no-output',
    );
    httpServer.$testReset();
    expect(thrown(() => httpServer.mount({ controllers: [WithDownload] })).code).toBe(
      'leyyo.http.render.with-download',
    );
  });

  it('[1.2.2] a route without an engine attached stops the mount with a developer error', () => {
    MemoryHttpProvider.create().attach();
    expect(() => httpServer.mount({ controllers: [OrderPages] })).toThrow(
      expect.objectContaining({ code: 'leyyo.http.render.no-engine' }),
    );
  });

  it('[1.2.3] of several engines, one is given by its name or as itself', async () => {
    const memory = MemoryHttpProvider.create().attach();
    TemplateMemory.create('plain').templates(TEMPLATES).attach();
    const fancy = TemplateMemory.create('fancy')
      .templates({ ...TEMPLATES, 'order-detail': '<h2>{{data.title}}</h2>' })
      .attach();
    expect(() => httpServer.mount({ controllers: [OrderPages] })).toThrow(
      expect.objectContaining({ code: 'leyyo.http.render.no-engine' }),
    );
    httpServer.$testReset();
    httpRender.configure({ engine: fancy });
    httpServer.mount({ controllers: [OrderPages] });
    const reply = await memory.inject({ method: 'GET', path: '/orders/one' });
    expect(reply.body).toContain('<h2>');
  });
});

describe('[1.3] maintenance', () => {
  it('[1.3.1] without a maintenance page the error page answers, with 503 and Retry-After', async () => {
    const memory = pages();
    const until = new Date(Date.now() + 60_000).toISOString();
    httpMaintenance.$testApply('on', { path: '/orders/one', reason: 'upgrade', until });
    const reply = await memory.inject({ method: 'GET', path: '/orders/one' });
    expect([reply.status, reply.body]).toEqual([503, expect.stringContaining('<h1>503</h1>')]);
    expect(reply.headers['Retry-After']).toBeDefined();
  });

  it('[1.3.2] the maintenance template gets the reason and the end', async () => {
    httpRender.configure({ maintenance: 'maintenance' });
    const memory = pages();
    const until = new Date(Date.now() + 60_000).toISOString();
    httpMaintenance.$testApply('on', { path: '/orders/one', reason: 'upgrade', until });
    const reply = await memory.inject({ method: 'GET', path: '/orders/one' });
    expect([reply.status, reply.body]).toEqual([503, `<p>upgrade until ${until}</p>`]);
    const locked = await memory.inject({ method: 'GET', path: '/orders/locked' });
    expect([locked.status, locked.body]).toEqual([409, expect.stringContaining('<h1>409</h1>')]);
  });

  it('[1.3.3] the page of the command wins on a @Render route; a JSON route stays JSON', async () => {
    httpRender.configure({ maintenance: 'maintenance' });
    const memory = pages();
    httpMaintenance.$testApply('on', { path: '/orders/one', page: '<h1>Back soon</h1>' });
    httpMaintenance.$testApply('on', { path: '/orders/json', page: '<h1>Back soon</h1>' });
    const page = await memory.inject({ method: 'GET', path: '/orders/one' });
    expect([page.status, page.contentType, page.body]).toEqual([
      503,
      'text/html; charset=utf-8',
      '<h1>Back soon</h1>',
    ]);
    const json = await memory.inject({ method: 'GET', path: '/orders/json' });
    expect(json.status).toBe(503);
    expect(JSON.stringify(json.body)).not.toContain('Back soon');
  });
});

@ErrorDef({ message: 'Order {{orderId}} is missing' })
class OrderMissingError extends NotFoundError {}

class DraftDto {
  @Field('text') title!: string;
  @Field('boolean') isDraft!: boolean;
}

class SaveDto {
  @Field('text | undefined') title?: string;
}

@Controller({ path: '/more' })
class MorePages {
  @Get('/draft')
  @Output(DraftDto)
  @Render((r: DraftDto) => (r.isDraft ? 'order-draft' : 'order-detail'))
  draft(): DraftDto {
    return { title: 'D', isDraft: true };
  }

  @Get('/final')
  @Output(DraftDto)
  @Render((r: DraftDto) => (r.isDraft ? 'order-draft' : 'order-detail'))
  final(): DraftDto {
    return { title: 'F', isDraft: false };
  }

  @Get('/nameless')
  @Output(DraftDto)
  @Render(() => '')
  nameless(): DraftDto {
    return { title: 'N', isDraft: false };
  }

  @Get('/missing')
  @Output(OrderDto)
  @Render('order-detail', { errors: { 404: 'own-not-found' } })
  missing(): OrderDto {
    throw new OrderMissingError({ orderId: 3 });
  }

  @Get('/gone')
  @Output(OrderDto)
  @Render('order-detail')
  gone(): OrderDto {
    throw new OrderMissingError({ orderId: 4 });
  }

  @Get('/locked')
  @Output(OrderDto)
  @Render('order-detail')
  locked(): OrderDto {
    throw new OrderLockedError({ orderId: 5 });
  }

  @Post('/save')
  @Input(SaveDto)
  @Output(OrderDto)
  @Render('order-detail')
  @Redirect((r: OrderDto) => (r.title === 'saved' ? '/more/final' : undefined))
  save(input: SaveDto): OrderDto {
    return { title: input.title ?? 'saved' };
  }
}

const MORE_TEMPLATES = {
  ...TEMPLATES,
  'order-draft': '<p>draft {{data.title}}</p>',
  'not-found': '<p>not found: {{error.name}}</p>',
  'own-not-found': '<p>own 404</p>',
  'any-404': '<p>any 404</p>',
  conflict: '<p>conflict {{error.message}}</p>',
};

function more(): MemoryHttpProvider {
  httpServer.$testReset();
  provider.$testClear('http-server');
  provider.$testClear('template');
  const memory = MemoryHttpProvider.create().attach();
  TemplateMemory.create().templates(MORE_TEMPLATES).attach();
  httpServer.mount({ controllers: [MorePages] });
  return memory;
}

describe('[1.4] templates by answer, error pages by name or status, redirects', () => {
  it('[1.4.1] the template is picked by the answer; a pick without a name is a developer error', async () => {
    const memory = more();
    const draft = await memory.inject({ method: 'GET', path: '/more/draft' });
    expect([draft.status, draft.body]).toEqual([200, '<p>draft D</p>']);
    const final = await memory.inject({ method: 'GET', path: '/more/final' });
    expect([final.status, final.body]).toEqual([200, '<h1>F</h1>']);
    const nameless = await memory.inject({ method: 'GET', path: '/more/nameless' });
    expect(nameless.status).toBe(500);
  });

  it('[1.4.2] an error page by the name of the error or a class it extends, before its status; the route over the application', async () => {
    httpRender.configure({
      error: 'error',
      errors: { NotFoundError: 'not-found', 404: 'any-404', OrderLockedError: 'conflict' },
    });
    const memory = more();
    const gone = await memory.inject({ method: 'GET', path: '/more/gone' });
    expect([gone.status, gone.body]).toEqual([404, '<p>not found: OrderMissingError</p>']);
    const locked = await memory.inject({ method: 'GET', path: '/more/locked' });
    expect([locked.status, locked.body]).toEqual([409, '<p>conflict Order 5 is locked</p>']);
    // The route's 404 does not replace the application's name: a name wins over a status.
    const missing = await memory.inject({ method: 'GET', path: '/more/missing' });
    expect(missing.body).toBe('<p>not found: OrderMissingError</p>');
    httpRender.configure({ error: 'error' });
    const own = await more().inject({ method: 'GET', path: '/more/missing' });
    expect([own.status, own.body]).toEqual([404, '<p>own 404</p>']);
    const plain = await more().inject({ method: 'GET', path: '/more/gone' });
    expect(plain.body).toBe('<h1>OrderMissingError</h1><p>Order 4 is missing</p>');
  });

  it('[1.4.3] an error page keyed by no error status or name stops the mount', () => {
    httpRender.configure({ errors: { 200: 'error' } });
    MemoryHttpProvider.create().attach();
    TemplateMemory.create().templates(MORE_TEMPLATES).attach();
    expect(thrown(() => httpServer.mount({ controllers: [MorePages] })).code).toBe(
      'leyyo.http.render.invalid-error-page',
    );
  });

  it('[1.4.4] a redirect renders no page; without one the page answers', async () => {
    const memory = more();
    const saved = await memory.inject({ method: 'POST', path: '/more/save', body: {} });
    expect([saved.status, saved.headers['Location'], saved.body]).toEqual([
      303,
      '/more/final',
      undefined,
    ]);
    const other = await memory.inject({ method: 'POST', path: '/more/save', body: { title: 'x' } });
    expect([other.status, other.contentType, other.body]).toEqual([
      201,
      'text/html; charset=utf-8',
      '<h1>x</h1>',
    ]);
  });
});
