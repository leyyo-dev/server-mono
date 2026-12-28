import { ErrorDef, NotFoundError } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/** No route has the method and the path. */
@ErrorDef(FQN, {
  message: 'No route for {{method}} {{path}}',
  // Made by the server for every path a scanner tries; its frames are the server's own.
  hasFrames: false,
})
export class RouteNotFoundError extends NotFoundError {}
