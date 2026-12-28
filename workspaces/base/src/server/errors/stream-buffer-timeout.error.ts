import { ErrorDef, GatewayTimeoutError } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/**
 * A stream answer (server-sent events, NDJSON) on a platform that cannot send an answer in parts
 * (a function platform, `httpServer.dispatch`) did not end within the request timeout of the
 * server (`requestTimeoutMs`), so it was stopped; params `{ timeoutMs }`. 504.
 */
@ErrorDef(FQN, {
  message: 'The stream did not end within {{timeoutMs}} ms',
  isShown: true,
})
export class StreamBufferTimeoutError extends GatewayTimeoutError {}
