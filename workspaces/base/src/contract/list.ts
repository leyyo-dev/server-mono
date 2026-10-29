import { definePipe, Dto, Field, generic, type TypeInput, type TypeNode } from '@leyyo/core';
import { Query } from './source.ts';

/** The page of a list: its records, the number of all matching records and the offset used. */
@Dto({ params: ['T'] })
export class HttpList<T> {
  @Field('T[]') items: T[] = [];
  /** All records that match the filters, sent as `Total-Count`. */
  @Field('integer') total = 0;
  /** The offset the call really used (it may correct the asked one), sent as `Result-Offset`. */
  @Field('integer') offset = 0;

  /**
   * A page of records: `return HttpList.of(orders, { total, offset })`. The route declares
   * `@Output(HttpList.type(OrderDto))`; the server sends the records as a plain array and the
   * numbers as headers.
   */
  static of<T>(
    items: readonly T[],
    paging: { readonly total: number; readonly offset: number },
  ): HttpList<T> {
    const list = new HttpList<T>();
    list.items = [...items];
    list.total = paging.total;
    list.offset = paging.offset;
    return list;
  }

  /** The output type of a list route: `@Output(HttpList.type(OrderDto))`. */
  static type(item: TypeInput): TypeNode {
    return generic(HttpList, item);
  }
}

/** The default and the largest `limit` of a list. */
export const PAGE_LIMITS = Object.freeze({ default: 20, max: 100 });

const LimitRange = definePipe({
  fqn: 'leyyo.http.LimitRange',
  mode: 'afterValidate',
  // A value out of range is corrected, never refused.
  transform: (value) =>
    typeof value === 'number' ? Math.min(Math.max(Math.trunc(value), 1), PAGE_LIMITS.max) : value,
});

const OffsetRange = definePipe({
  fqn: 'leyyo.http.OffsetRange',
  mode: 'afterValidate',
  transform: (value) => (typeof value === 'number' ? Math.max(Math.trunc(value), 0) : value),
});

/**
 * Paging of a list route: `limit` and `offset` in the query, corrected into range (never
 * refused). Extend it with the filters: `class OrderQuery extends PageQuery { ... }`.
 */
export class PageQuery {
  @Query() @Field('integer') @LimitRange() limit: number = PAGE_LIMITS.default;
  @Query() @Field('integer') @OffsetRange() offset = 0;
}
