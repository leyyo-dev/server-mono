import { ErrorDef, UnprocessableContentError } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/**
 * The content of an uploaded file is not the media type it was sent as (a program sent as
 * `image/png`), found by the sniffer of `@leyyo/file-probe`; params `{ field, declared, detected }`.
 * 422.
 */
@ErrorDef(FQN, {
  message: 'The content of the file of {{field}} is {{detected}}, not {{declared}}',
})
export class UploadContentMismatchError extends UnprocessableContentError {}
