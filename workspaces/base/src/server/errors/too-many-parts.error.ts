import { ContentTooLargeError, ErrorDef } from '@leyyo/core';

/** A multipart form has more parts (fields and files) than the server takes. */
@ErrorDef({
  message: 'The form has more than {{limit}} parts',
  group: 'validation',
  fqn: 'leyyo.http.TooManyPartsError',
})
export class TooManyPartsError extends ContentTooLargeError {}
