import { ContentTooLargeError, ErrorDef } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/** A multipart form has more parts (fields and files) than the server takes. */
@ErrorDef(FQN, {
  message: 'The form has more than {{limit}} parts',
  group: 'validation',
})
export class TooManyPartsError extends ContentTooLargeError {}
