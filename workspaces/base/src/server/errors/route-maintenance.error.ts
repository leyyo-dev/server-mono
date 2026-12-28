import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/** The route is off for maintenance: 503, with the reason and the end time when given. */
@ErrorDef(FQN, {
  message: 'The route is off for maintenance',
  isShown: true,
})
export class RouteMaintenanceError extends ServiceUnavailableError {}
