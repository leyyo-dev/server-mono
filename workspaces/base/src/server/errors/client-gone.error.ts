import { BadRequestError, ErrorDef } from '@leyyo/core';

/**
 * The client closed its connection before the answer was written (server-27): the reason of the
 * request's abort signal (`HttpRequest.signal`, `ctx.signal`). It is never sent, nobody waits for
 * it; it tells a handler, a query or a GraphQL operation over HTTP that it may stop. 400.
 */
@ErrorDef({
  message: 'The client closed the connection before the answer',
  fqn: 'leyyo.http.ClientGoneError',
})
export class ClientGoneError extends BadRequestError {}
