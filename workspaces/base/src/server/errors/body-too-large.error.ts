import { ContentTooLargeError, ErrorDef } from '@leyyo/core';

/** The request body is larger than the server takes. */
@ErrorDef({
  message: 'The request body is larger than {{limitBytes}} bytes',
  group: 'validation',
  fqn: 'leyyo.http.BodyTooLargeError',
})
export class BodyTooLargeError extends ContentTooLargeError {}
