import { Config, Field } from '@leyyo/core';

/**
 * `HTTP_SHOULD_LOG_ACCESS`: whether the server writes an access log line per answered request;
 * off by default, as what stands in front of the service (an Ingress, a gateway, a load balancer)
 * often writes one already.
 */
@Config('leyyo.http.AccessLogConfig', { prefix: 'HTTP' })
export class AccessLogConfig {
  @Field('boolean') shouldLogAccess = false;
}
