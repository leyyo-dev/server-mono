import { Config, Field } from '@leyyo/core';

/**
 * `HTTP_MAINTENANCE_CAN_SWITCH_FROM_HUB`: whether the central application may turn routes off
 * through the hub; off by default, so its channels are not even listened to.
 */
@Config('leyyo.http.MaintenanceConfig', { prefix: 'HTTP_MAINTENANCE' })
export class MaintenanceConfig {
  @Field('boolean') canSwitchFromHub = false;
}
