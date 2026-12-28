import { ErrorDef, RequestTimeoutError } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/**
 * A request did not arrive in full within the limit of a `node:http` server (`headersTimeoutMs`
 * or `requestTimeoutMs`), so it was answered and its connection closed; params `{ limitMs }`.
 * 408.
 */
@ErrorDef(FQN, {
  message: 'The request did not arrive within {{limitMs}} ms',
  isShown: true,
})
export class RequestTooSlowError extends RequestTimeoutError {}
