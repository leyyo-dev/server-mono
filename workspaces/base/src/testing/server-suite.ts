import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BaseError, ErrorDef, Field, Input, Output, provider } from '@leyyo/core';
import {
  Body,
  contract,
  Controller,
  Delete,
  Get,
  Header,
  HTTP_RESPONSE,
  HttpApi,
  HttpList,
  httpServer,
  PageQuery,
  Path,
  Post,
  Status,
  Upload,
  type HttpFile,
  type HttpServerOptions,
  type HttpServerProvider,
} from '@leyyo/server';
import type { HandlerContext } from '@leyyo/core';

/**
 * The behaviour every HTTP server provider must have, run against a real port with `fetch`:
 * `serverSuite(1, (http) => FastifyProvider.create().http(http).attach())`.
 */

@ErrorDef({ code: 'suite.order-locked', status: 409, message: 'Order {{orderId}} is locked' })
class OrderLockedError extends BaseError {}

class OrderDto {
  @Field('integer') id!: number;
  @Field('text') title!: string;
}

class OrderIdDto {
  @Path() @Field('integer') orderId!: number;
}

class NewOrderDto {
  @Field('text') title!: string;
  @Header('Accept-Language') @Field('text | undefined') language?: string;
}

class AvatarDto {
  @Path() @Field('integer') orderId!: number;
  @Body() @Field('text') caption!: string;
  @Upload({ maxSizeBytes: 10, types: ['image/png'] })
  @Field('leyyo.http.HttpFile')
  image!: HttpFile;
}

@HttpApi('/orders')
class SuiteApi {
  @Get('/:orderId')
  @Input(OrderIdDto)
  @Output(OrderDto)
  one(input: OrderIdDto): Promise<OrderDto> {
    return contract(input);
  }

  @Get()
  @Input(PageQuery)
  @Output(HttpList.type(OrderDto))
  list(input: PageQuery): Promise<HttpList<OrderDto>> {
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
  avatar(input: AvatarDto): Promise<{ size: number; caption: string; text: string }> {
    return contract(input);
  }
}

@Controller()
class SuiteController extends SuiteApi {
  override one(input: OrderIdDto): Promise<OrderDto> {
    if (input.orderId === 13) {
      return Promise.reject(new OrderLockedError({ orderId: 13 }));
    }
    return Promise.resolve(Object.assign(new OrderDto(), { id: input.orderId, title: 'one' }));
  }

  override list(input: PageQuery): Promise<HttpList<OrderDto>> {
    const items = [1, 2, 3].map((id) => Object.assign(new OrderDto(), { id, title: 't' }));
    return Promise.resolve(
      HttpList.of(items.slice(0, input.limit), { limit: input.limit, offset: 0, total: 3 }),
    );
  }

  override create(input: NewOrderDto, ctx?: HandlerContext): Promise<OrderDto> {
    ctx?.find(HTTP_RESPONSE)?.setHeader('Content-Language', input.language ?? 'en');
    return Promise.resolve(Object.assign(new OrderDto(), { id: 9, title: input.title }));
  }

  override remove(): Promise<void> {
    return Promise.resolve();
  }

  override async avatar(
    input: AvatarDto,
  ): Promise<{ size: number; caption: string; text: string }> {
    const text = new TextDecoder().decode(await input.image.arrayBuffer());
    return { size: input.image.size, caption: input.caption, text };
  }
}

/**
 * Sends a request to a provider without a network (a function platform): it builds the
 * platform's event from the web `Request` and turns the platform's result into a `Response`.
 */
export type SuiteSender = (server: HttpServerProvider, request: Request) => Promise<Response>;

/**
 * Runs the shared tests as file `file` of the provider's tests: over the network with `fetch`,
 * or through `send` for providers without a port.
 */
export function serverSuite(
  file: number,
  attach: (http: HttpServerOptions) => HttpServerProvider,
  send?: SuiteSender,
): void {
  const id = (suite: number, test?: number): string =>
    `[${String(file)}.${String(suite)}${test === undefined ? '' : `.${String(test)}`}]`;
  let origin = '';
  let server: HttpServerProvider;
  const call = (path: string, init?: RequestInit): Promise<Response> =>
    send === undefined
      ? fetch(`${origin}/suite${path}`, init)
      : send(server, new Request(`http://function.test/suite${path}`, init));

  beforeAll(async () => {
    server = attach({ port: 0, host: '127.0.0.1', contextPath: 'suite', bodyLimitBytes: 200 });
    httpServer.mount({ controllers: [SuiteController] });
    const address = await server.listen();
    origin = `http://127.0.0.1:${String(address.port)}`;
  });

  afterAll(async () => {
    await httpServer.close();
    httpServer.$testReset();
    provider.$testClear('http-server');
  });

  describe(`${id(1)} HTTP server provider`, () => {
    it(`${id(1, 1)} reads path and query; a list is the items and pagination envelope`, async () => {
      const one = await call('/orders/7');
      expect(one.status).toBe(200);
      expect(one.headers.get('content-type')).toContain('application/json');
      expect(await one.json()).toEqual({ id: 7, title: 'one' });
      const list = await call('/orders?limit=2');
      expect(await list.json()).toEqual({
        items: [
          { id: 1, title: 't' },
          { id: 2, title: 't' },
        ],
        pagination: { limit: 2, offset: 0, total: 3 },
      });
      expect(list.headers.get('total-count')).toBeNull();
      expect(list.headers.get('result-offset')).toBeNull();
    });

    it(`${id(1, 2)} reads a JSON body and headers; statuses and response headers follow the handler`, async () => {
      const created = await call('/orders', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'accept-language': 'tr',
          'correlation-id': 'suite-1',
        },
        body: JSON.stringify({ title: 'new' }),
      });
      expect(created.status).toBe(201);
      expect(created.headers.get('content-language')).toBe('tr');
      expect(created.headers.get('correlation-id')).toBe('suite-1');
      expect(await created.json()).toEqual({ id: 9, title: 'new' });
      const removed = await call('/orders/7', { method: 'DELETE' });
      expect(removed.status).toBe(204);
      expect(await removed.text()).toBe('');
    });

    it(`${id(1, 3)} errors share one body: handler errors, unknown routes, bad and large bodies`, async () => {
      const locked = await call('/orders/13');
      expect(locked.status).toBe(409);
      expect(await locked.json()).toMatchObject({ params: { $code: 'suite.order-locked' } });
      const missing = await call('/nothing');
      expect(missing.status).toBe(404);
      expect(await missing.json()).toMatchObject({
        params: { $code: 'leyyo.http.route-not-found' },
      });
      const post = (body: string) =>
        call('/orders', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
        });
      const broken = await post('{"title":');
      expect(broken.status).toBe(400);
      expect(await broken.json()).toMatchObject({ params: { $code: 'leyyo.http.invalid-body' } });
      const large = await post(JSON.stringify({ title: 'x'.repeat(500) }));
      expect(large.status).toBe(413);
      expect(await large.json()).toMatchObject({
        params: { $code: 'leyyo.http.body-too-large' },
      });
    });

    it(`${id(1, 4)} takes multipart uploads with their form fields; limits are checked`, async () => {
      const send = (content: string, type: string) => {
        const form = new FormData();
        form.append('caption', 'front');
        form.append('image', new Blob([content], { type }), 'a.png');
        return call('/orders/1/avatar', { method: 'POST', body: form });
      };
      const ok = await send('png!', 'image/png');
      expect(ok.status).toBe(202);
      expect(await ok.json()).toEqual({ size: 4, caption: 'front', text: 'png!' });
      expect((await send('x'.repeat(40), 'image/png')).status).toBe(413);
      expect((await send('txt', 'text/plain')).status).toBe(422);
    });
  });
}
