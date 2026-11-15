import { Config, Field } from '@leyyo/core';

/**
 * `SERVER_IS_BAGGAGE_TRUSTED`: whether the server takes the context fields of an incoming W3C
 * `baggage` header (`propagation.fromHeaders`); off by default, so a client cannot set them. An
 * internal service behind the gateway, whose callers are other services, turns it on.
 * `.http({ isBaggageTrusted })` of the setup wins over it.
 */
@Config('leyyo.http.BaggageConfig', { prefix: 'SERVER' })
export class BaggageConfig {
  @Field('boolean') isBaggageTrusted = false;
}
