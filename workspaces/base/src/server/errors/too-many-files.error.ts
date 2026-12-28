import { ContentTooLargeError, ErrorDef } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/** A multipart form has more files than the server takes (`MULTIPART_FILES_LIMIT`). */
@ErrorDef(FQN, {
  message: 'The form has more than {{limit}} files',
  group: 'validation',
})
export class TooManyFilesError extends ContentTooLargeError {}
