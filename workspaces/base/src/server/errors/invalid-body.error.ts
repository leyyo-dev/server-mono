import { BadRequestError, ErrorDef } from '@leyyo/core';

/** The request body is not valid JSON (or not a readable form). */
@ErrorDef({
  message: 'The request body cannot be read',
  group: 'validation',
  fqn: 'leyyo.http.InvalidBodyError',
})
export class InvalidBodyError extends BadRequestError {}
