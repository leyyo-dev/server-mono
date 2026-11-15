import { Alias, Config, Field } from '@leyyo/core';

/** The HTTP server (`SERVER_*`); the maintenance switch is `MaintenanceConfig` (`SERVER_MAINTENANCE_*`). */
@Config('leyyo.http.ServerConfig', { prefix: 'SERVER' })
export class ServerConfig {
  /**
   * `SERVER_IS_BAGGAGE_TRUSTED`: whether the server takes the context fields of an incoming W3C
   * `baggage` header (`propagation.fromHeaders`); off by default, so a client cannot set them. An
   * internal service behind the gateway, whose callers are other services, turns it on.
   * `.http({ isBaggageTrusted })` of the setup wins over it.
   */
  @Field('boolean') isBaggageTrusted = false;
  /**
   * `SERVER_SHOULD_LOG_ACCESS`: whether the server writes an access log line per answered request;
   * off by default, as what stands in front of the service (an Ingress, a gateway, a load
   * balancer) often writes one already. The older key `HTTP_SHOULD_LOG_ACCESS` is still read when
   * the new one is not set.
   */
  @Field('boolean') @Alias('HTTP_SHOULD_LOG_ACCESS') shouldLogAccess = false;
}

/**
 * The older name of `ServerConfig`, the section of the HTTP server; kept for old code.
 * @alias ServerConfig
 */
export const BaggageConfig = ServerConfig;
/**
 * The older name of `ServerConfig`, the section of the HTTP server; kept for old code.
 * @alias ServerConfig
 */
export type BaggageConfig = ServerConfig;
/**
 * The older name of `ServerConfig`, the section of the HTTP server; kept for old code.
 * @alias ServerConfig
 */
export const AccessLogConfig = ServerConfig;
/**
 * The older name of `ServerConfig`, the section of the HTTP server; kept for old code.
 * @alias ServerConfig
 */
export type AccessLogConfig = ServerConfig;
