import { BadRequestError, ErrorDef } from '@leyyo/core';

/**
 * The path of the request cannot be read: a malformed URL or percent-encoding, or a path that
 * frameworks read differently (an empty, dot or backslash segment, `requestTarget`).
 */
@ErrorDef({
  message: 'The request path cannot be read',
  group: 'validation',
  fqn: 'leyyo.http.InvalidPathError',
})
export class InvalidPathError extends BadRequestError {}
