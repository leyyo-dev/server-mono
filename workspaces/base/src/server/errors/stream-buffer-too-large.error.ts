import { ErrorDef, InsufficientStorageError } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/**
 * A stream answer read to its end (`bufferReply` with `maxBytes`, `httpServer.dispatch` of a bulk
 * entry) passed the bytes it may take before it ended, so it was stopped there instead of read into
 * memory whole; params `{ maxBytes }`. 507.
 */
@ErrorDef(FQN, {
  message: 'The stream passed {{maxBytes}} bytes',
  isShown: true,
})
export class StreamBufferTooLargeError extends InsufficientStorageError {}
