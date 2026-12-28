import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/**
 * The client closed its connection before the answer was written (server-27): the reason of the
 * request's abort signal (`HttpRequest.signal`, `ctx.signal`). It is never sent, nobody waits for
 * it; it tells a handler, a query or a GraphQL operation over HTTP that it may stop. A server that
 * closes the connection itself (the end of its drain time) does not cause it. 400.
 */
@ErrorDef(FQN, {
  message: 'The client closed the connection before the answer',
})
export class ClientGoneError extends BadRequestError {}
