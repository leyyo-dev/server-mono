import { ContentTooLargeError, ErrorDef } from '@leyyo/core';

/** An uploaded file is larger than its field takes. */
@ErrorDef({
  message: 'The file of {{field}} is larger than {{maxSizeBytes}} bytes',
  group: 'validation',
  fqn: 'leyyo.http.UploadTooLargeError',
})
export class UploadTooLargeError extends ContentTooLargeError {}
