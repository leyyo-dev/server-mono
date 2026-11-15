import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';

/** The route is off for maintenance: 503, with the reason and the end time when given. */
@ErrorDef({
  message: 'The route is off for maintenance',
  fqn: 'leyyo.http.RouteMaintenanceError',
  isShown: true,
})
export class RouteMaintenanceError extends ServiceUnavailableError {}
