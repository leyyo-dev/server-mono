import { Alias, Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * `SERVER_MAINTENANCE_CAN_SWITCH_FROM_HUB`: whether the central application may turn routes off
 * through the hub; off by default, so its channels are not even listened to. The older key
 * `HTTP_MAINTENANCE_CAN_SWITCH_FROM_HUB` is still read when the new one is not set.
 */
@Config(FQN, { prefix: 'SERVER_MAINTENANCE' })
export class MaintenanceConfig {
  @Field('boolean')
  @Alias('HTTP_MAINTENANCE_CAN_SWITCH_FROM_HUB')
  canSwitchFromHub = false;
}
