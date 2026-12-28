import { ContentTooLargeError, ErrorDef } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/** An uploaded file is larger than its field takes. */
@ErrorDef(FQN, {
  message: 'The file of {{field}} is larger than {{maxSizeBytes}} bytes',
  group: 'validation',
})
export class UploadTooLargeError extends ContentTooLargeError {}
