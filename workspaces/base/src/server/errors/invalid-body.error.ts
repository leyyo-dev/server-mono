import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/** The request body is not valid JSON (or not a readable form). */
@ErrorDef(FQN, {
  message: 'The request body cannot be read',
  group: 'validation',
})
export class InvalidBodyError extends BadRequestError {}
