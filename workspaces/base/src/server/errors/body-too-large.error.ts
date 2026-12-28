import { ContentTooLargeError, ErrorDef } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/** The request body is larger than the server takes. */
@ErrorDef(FQN, {
  message: 'The request body is larger than {{limitBytes}} bytes',
  group: 'validation',
})
export class BodyTooLargeError extends ContentTooLargeError {}
