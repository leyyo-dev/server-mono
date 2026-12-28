import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/** A multipart form has a file in a field the route does not take (no `@Upload` of that name). */
@ErrorDef(FQN, {
  message: 'The route takes no file in {{field}}',
  group: 'validation',
})
export class UnexpectedUploadError extends BadRequestError {}
