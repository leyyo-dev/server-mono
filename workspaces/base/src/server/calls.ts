import { defineAslRules } from '@leyyo/core';

/** What the context knows about the running HTTP call. */
export interface HttpCallFields {
  /** The method, e.g. `GET` (OpenTelemetry `http.request.method`). */
  readonly method: string;
  /** The route template, context path included, e.g. `/orders-api/orders/:orderId` (`http.route`). */
  readonly route: string;
  /** The raw path without the query, e.g. `/orders-api/orders/7` (`url.path`). */
  readonly path: string;
}

/** What the context knows about the running invocation of a function platform. */
export interface FaasCallFields {
  /** The platform's id of the invocation (`faas.invocation_id`), when it gives one. */
  readonly invocationId: string;
  /** Whether it is the first invocation of the process (`faas.coldstart`). */
  readonly isColdStart: boolean;
}

/**
 * The running HTTP call, written by the server when the call starts: `httpCall.route`,
 * `httpCall.path`. Small values only; the request itself stays out of the context (`HTTP_REQUEST`).
 */
export const httpCall = defineAslRules<HttpCallFields>('leyyo.server.HttpCall', {
  method: { type: 'text', kinds: ['http'] },
  route: { type: 'text', kinds: ['http'] },
  path: { type: 'text', kinds: ['http'] },
});

/**
 * The running invocation of a function platform (AWS Lambda, Azure Functions, Cloud Run
 * functions), written next to `httpCall`: `faasCall.invocationId`, `faasCall.isColdStart`.
 */
export const faasCall = defineAslRules<FaasCallFields>('leyyo.server.Faas', {
  invocationId: { type: 'text', kinds: ['http'] },
  isColdStart: { type: 'boolean', kinds: ['http'] },
});
