import { ErrorDef, NotFoundError } from '@leyyo/core';
import { FQN } from '../../namespace.ts';

/** No route has the method and the path. */
@ErrorDef(FQN, {
  message: 'No route for {{method}} {{path}}',
})
export class RouteNotFoundError extends NotFoundError {}
