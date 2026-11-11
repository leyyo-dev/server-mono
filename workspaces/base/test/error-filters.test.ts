import { strict as assert } from 'node:assert';
import { afterEach, describe, test } from 'vitest';
import {
  asl,
  ConflictError,
  correlation,
  ErrorDef,
  errorTexts,
  Field,
  Input,
  provider,
  type ErrorResponse,
} from '@leyyo/core';
import { Get, Path } from '@leyyo/common-http';
import {
  Controller,
  ErrorFilter,
  errorReply,
  httpErrorFilters,
  httpServer,
  MemoryHttpProvider,
  problemJsonFilter,
  type HttpErrorFilter,
} from '@leyyo/server';

@ErrorDef({ message: 'Order {{orderId}} is locked', fqn: 'test.filters.OrderLockedError' })
class OrderLockedError extends ConflictError {}

class OrderIdDto {
  @Path() @Field('integer') orderId!: number;
}

/** Answers every error as plain text: `text:<name>`. */
const textFilter =
  (tag: string): HttpErrorFilter =>
  ({ standard, body }) => ({
    ...standard,
    body: `${tag}:${body.name}`,
    contentType: 'text/plain',
  });

/** Answers only the errors of one name. */
const onlyLocked: HttpErrorFilter = ({ error, standard }) =>
  error instanceof OrderLockedError ? { ...standard, status: 423 } : undefined;

const failing: HttpErrorFilter = () => {
  throw new ConflictError({ reason: 'a filter of the test fails' });
};

@Controller({ path: '/orders' })
@ErrorFilter(textFilter('controller'))
class OrderController {
  @Get('/:orderId')
  @Input(OrderIdDto)
  one(input: OrderIdDto): Promise<number> {
    return Promise.reject(new OrderLockedError({ orderId: input.orderId }));
  }

  @Get('/:orderId/own')
  @Input(OrderIdDto)
  @ErrorFilter(onlyLocked)
  own(input: OrderIdDto): Promise<number> {
    return Promise.reject(new OrderLockedError({ orderId: input.orderId }));
  }
}

@Controller({ path: '/plain' })
class PlainController {
  @Get('/:orderId')
  @Input(OrderIdDto)
  one(input: OrderIdDto): Promise<number> {
    return Promise.reject(new OrderLockedError({ orderId: input.orderId }));
  }
}

function server(): MemoryHttpProvider {
  const memory = MemoryHttpProvider.create().attach();
  httpServer.mount({ controllers: [OrderController, PlainController] });
  return memory;
}

afterEach(() => {
  httpErrorFilters.$testReset();
  errorTexts.$testReset();
  correlation.$testReset();
  httpServer.$testReset();
  provider.$testClear('http-server');
});

describe('[3.1] the standard answer', () => {
  test('[3.1.1] the name of the error is the status text', async () => {
    const reply = await server().inject({ method: 'GET', path: '/plain/7' });
    assert.equal(reply.status, 409);
    assert.equal(reply.statusText, 'test.filters.OrderLockedError');
    assert.equal((reply.body as ErrorResponse).name, 'test.filters.OrderLockedError');
  });

  test('[3.1.2] a route that is not found has its name as the status text', async () => {
    const reply = await server().inject({ method: 'GET', path: '/nowhere' });
    assert.equal(reply.status, 404);
    assert.equal(reply.statusText, 'leyyo.http.RouteNotFoundError');
  });

  test('[3.1.3] a name that is not visible ASCII is never a status text', () => {
    // Without an FQN the name is the class name, in any letters.
    @ErrorDef({ message: 'Bad' })
    class ÜnicodeError extends ConflictError {}
    const reply = errorReply(new ÜnicodeError());
    assert.equal(reply.statusText, undefined);
    assert.equal(reply.status, 409);
  });
});

describe('[3.2] error filters', () => {
  test('[3.2.1] the filter of the application answers every error', async () => {
    httpErrorFilters.add(textFilter('app'));
    const memory = server();
    const plain = await memory.inject({ method: 'GET', path: '/plain/7' });
    assert.equal(plain.body, 'app:test.filters.OrderLockedError');
    assert.equal(plain.contentType, 'text/plain');
    const missing = await memory.inject({ method: 'GET', path: '/nowhere' });
    assert.equal(missing.body, 'app:leyyo.http.RouteNotFoundError');
  });

  test('[3.2.2] the controller filter comes before the application one', async () => {
    httpErrorFilters.add(textFilter('app'));
    const reply = await server().inject({ method: 'GET', path: '/orders/7' });
    assert.equal(reply.body, 'controller:test.filters.OrderLockedError');
  });

  test('[3.2.3] the route filter comes before the controller one', async () => {
    const reply = await server().inject({ method: 'GET', path: '/orders/7/own' });
    assert.equal(reply.status, 423);
    assert.equal((reply.body as ErrorResponse).name, 'test.filters.OrderLockedError');
  });

  test('[3.2.4] a filter that gives nothing lets the next one answer', () => {
    httpErrorFilters.add(onlyLocked);
    httpErrorFilters.add(textFilter('app'));
    const reply = errorReply(new ConflictError());
    assert.equal(reply.body, 'app:leyyo.core.ConflictError');
  });

  test('[3.2.5] a filter that throws is skipped', () => {
    httpErrorFilters.add(failing);
    const reply = errorReply(new OrderLockedError({ orderId: 1 }));
    assert.equal(reply.status, 409);
    assert.equal((reply.body as ErrorResponse).name, 'test.filters.OrderLockedError');
  });

  test('[3.2.6] a filter sees the error as it is and runs in the call context', async () => {
    let seen: { error: unknown; correlation: string | undefined } | undefined;
    httpErrorFilters.add(({ error }) => {
      seen = { error, correlation: asl.correlationId };
      return undefined;
    });
    await server().inject({
      method: 'GET',
      path: '/plain/7',
      headers: { 'correlation-id': 'corr-7' },
    });
    assert.ok(seen?.error instanceof OrderLockedError);
    assert.equal(seen.error.params['orderId'], 7);
    assert.equal(seen.correlation, 'corr-7');
  });

  test('[3.2.7] the error event of a stream is never filtered', () => {
    httpErrorFilters.add(textFilter('app'));
    const reply = errorReply(new ConflictError(), { isFiltered: false });
    assert.equal((reply.body as ErrorResponse).name, 'leyyo.core.ConflictError');
  });
});

describe('[3.3] RFC 9457', () => {
  test('[3.3.1] the ready filter answers application/problem+json', async () => {
    httpErrorFilters.add(problemJsonFilter);
    const reply = await server().inject({
      method: 'GET',
      path: '/plain/7',
      headers: { 'correlation-id': 'corr-9' },
    });
    assert.equal(reply.status, 409);
    assert.equal(reply.contentType, 'application/problem+json');
    assert.equal(reply.statusText, 'test.filters.OrderLockedError');
    const problem = JSON.parse(reply.body as string) as Record<string, unknown>;
    assert.equal(problem['type'], 'test.filters.OrderLockedError');
    assert.equal(problem['status'], 409);
    assert.equal(problem['detail'], 'Order 7 is locked');
    assert.equal(problem['instance'], 'corr-9');
    assert.deepEqual(problem['params'], { $status: 409, orderId: 7 });
    assert.equal(typeof problem['time'], 'number');
    assert.equal(problem['name'], undefined);
    assert.equal(problem['message'], undefined);
  });
});
