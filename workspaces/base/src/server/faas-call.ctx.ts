import { defineAslRules } from '@leyyo/core';

/** What the context knows about the running invocation of a function platform. */
export interface FaasCallFields {
  /** The platform's id of the invocation (`faas.invocation_id`), when it gives one. */
  readonly invocationId: string;
  /** Whether it is the first invocation of the process (`faas.coldstart`). */
  readonly isColdStart: boolean;
}

/**
 * The running invocation of a function platform (AWS Lambda, Azure Functions, Cloud Run
 * functions), written next to `httpCall`: `faasCall.invocationId`, `faasCall.isColdStart`.
 */
export const faasCall = defineAslRules<FaasCallFields>('leyyo.server.Faas', {
  invocationId: { type: 'leyyo.core.PlainText', kinds: ['http'], attribute: 'faas.invocation_id' },
  isColdStart: { type: 'boolean', kinds: ['http'], attribute: 'faas.coldstart' },
});
