import { ContentTooLargeError, ErrorDef } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/** A file field of a form has more files than its `maxCount` (`@Upload({ maxCount })`). */
@ErrorDef(FQN, {
  message: 'The field {{field}} takes at most {{maxCount}} files',
  group: 'validation',
})
export class UploadCountError extends ContentTooLargeError {}
