import { defineAslRules } from '@leyyo/core';

/** What the context knows about the running HTTP call. */
export interface HttpCallFields {
  /**
   * The method, e.g. `GET` (OpenTelemetry `http.request.method`).
   * @see OpenTelemetry Semantic Conventions
   */
  readonly method: string;
  /** The route template, context path included, e.g. `/orders-api/orders/:orderId` (`http.route`). */
  readonly route: string;
  /** The raw path without the query, e.g. `/orders-api/orders/7` (`url.path`). */
  readonly path: string;
}

/**
 * The running HTTP call, written by the server when the call starts: `httpCall.route`,
 * `httpCall.path`. Small values only; the request itself stays out of the context (`HTTP_REQUEST`).
 */
export const httpCall = defineAslRules<HttpCallFields>('leyyo.server.HttpCall', {
  method: { type: 'leyyo.core.PlainText', kinds: ['http'], attribute: 'http.request.method' },
  route: { type: 'leyyo.core.PlainText', kinds: ['http'], attribute: 'http.route' },
  path: { type: 'leyyo.core.PlainText', kinds: ['http'], attribute: 'url.path' },
});
