import { definePipe, Dto, Field, Fqn, generic, type TypeInput, type TypeNode } from '@leyyo/core';
import { Query } from './source.ts';

/**
 * How a list was cut: the paging the call really used and the number of matching records. A list
 * that is not paged leaves every field out (`{}`).
 */
@Fqn('leyyo.http.HttpPagination')
@Dto()
export class HttpPagination {
  /** The limit the call used. */
  @Field('integer | undefined') limit?: number;
  /** The offset the call really used (it may correct the asked one); `0` without an `offset`. */
  @Field('integer | undefined') offset?: number;
  /** All records that match the search and the filters. */
  @Field('integer | undefined') total?: number;
  /** Whether more records follow, for lists that don't count their records. */
  @Field('boolean | undefined') more?: boolean;
}

/** The paging of a list answer, as given to `HttpList.of`. */
export interface HttpPaging {
  readonly limit?: number;
  readonly offset?: number;
  readonly total?: number;
  readonly more?: boolean;
}

/** A list answer: its records in `items`, how the list was cut in `pagination`. */
@Fqn('leyyo.http.HttpList')
@Dto({ params: ['T'] })
export class HttpList<T> {
  @Field('T[]') items: T[] = [];
  /** How the list was cut; always there, `{}` for a list that is not paged. */
  @Field(HttpPagination) pagination: HttpPagination = new HttpPagination();

  /**
   * A list answer: `return HttpList.of(orders, { limit, offset, total })`, or `HttpList.of(pairs)`
   * for a list that is not paged. The route declares `@Output(HttpList.type(OrderDto))`; the
   * server sends `{ items, pagination }` as the body, never paging headers.
   */
  static of<T>(items: readonly T[], paging: HttpPaging = {}): HttpList<T> {
    const list = new HttpList<T>();
    list.items = [...items];
    // Fields not given stay undefined and are left out of the JSON: an unpaged list sends `{}`.
    list.pagination = Object.assign(new HttpPagination(), paging);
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
