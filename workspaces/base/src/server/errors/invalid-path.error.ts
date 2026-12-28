import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/**
 * The path of the request cannot be read: a malformed URL or percent-encoding, or a path that
 * frameworks read differently (an empty, dot or backslash segment, `requestTarget`).
 */
@ErrorDef(FQN, {
  message: 'The request path cannot be read',
  group: 'validation',
})
export class InvalidPathError extends BadRequestError {}
