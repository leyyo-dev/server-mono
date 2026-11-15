import { ErrorDef, NotFoundError } from '@leyyo/core';

/** No route has the method and the path. */
@ErrorDef({
  message: 'No route for {{method}} {{path}}',
  fqn: 'leyyo.http.RouteNotFoundError',
})
export class RouteNotFoundError extends NotFoundError {}
