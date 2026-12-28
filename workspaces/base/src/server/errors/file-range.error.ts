import { ErrorDef, RangeNotSatisfiableError } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/** A range that is outside the file. */
@ErrorDef(FQN, {
  message: 'The range {{range}} is outside the file of {{sizeBytes}} bytes',
})
export class FileRangeError extends RangeNotSatisfiableError {}
