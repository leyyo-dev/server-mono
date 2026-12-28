import { ErrorDef, UnprocessableContentError } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/** An uploaded file has a media type its field does not take. */
@ErrorDef(FQN, {
  message: 'The file of {{field}} must be one of {{types}}',
})
export class UploadTypeError extends UnprocessableContentError {}
