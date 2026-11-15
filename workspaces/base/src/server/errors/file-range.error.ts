import { ErrorDef, RangeNotSatisfiableError } from '@leyyo/core';

/** A range that is outside the file. */
@ErrorDef({
  message: 'The range {{range}} is outside the file of {{sizeBytes}} bytes',
  fqn: 'leyyo.http.FileRangeError',
})
export class FileRangeError extends RangeNotSatisfiableError {}
