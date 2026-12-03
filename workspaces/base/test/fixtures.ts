// Fixtures the tests of the base share. Only test files import this file.
import { Field } from '@leyyo/core';
import { Path } from '@leyyo/common-http';
import { httpServer, MemoryHttpProvider } from '@leyyo/server';

/** The path value `:orderId` of an order route. */
export class OrderIdDto {
  @Path()
  @Field('leyyo.core.Integer')
  orderId!: number;
}

type Controllers = NonNullable<NonNullable<Parameters<typeof httpServer.mount>[0]>['controllers']>;

/**
 * A memory server with `controllers` mounted, under the context path `orders-api` (`null`: the
 * provider's defaults).
 */
export function memoryServer(
  controllers: Controllers,
  contextPath: string | null = 'orders-api',
): MemoryHttpProvider {
  const setup = MemoryHttpProvider.create();
  const memory = (contextPath === null ? setup : setup.http({ contextPath })).attach();
  httpServer.mount({ controllers });
  return memory;
}
