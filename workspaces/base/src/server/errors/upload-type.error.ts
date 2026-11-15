import { ErrorDef, UnprocessableContentError } from '@leyyo/core';

/** An uploaded file has a media type its field does not take. */
@ErrorDef({
  message: 'The file of {{field}} must be one of {{types}}',
  fqn: 'leyyo.http.UploadTypeError',
})
export class UploadTypeError extends UnprocessableContentError {}
