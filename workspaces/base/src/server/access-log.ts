import { Config, config, correlation, Field, logger } from '@leyyo/core';
import type { HttpReply, HttpRequest } from './provider.ts';

/**
 * `HTTP_SHOULD_LOG_ACCESS`: whether the server writes an access log line per answered request;
 * off by default, as what stands in front of the service (an Ingress, a gateway, a load balancer)
 * often writes one already.
 */
@Config('leyyo.http.AccessLogConfig', { prefix: 'HTTP' })
export class AccessLogConfig {
  @Field('boolean') shouldLogAccess = false;
}

/** Writes the access log of the HTTP server: one `info` line of `leyyo.http.Access` per request. */
export interface AccessLog {
  /**
   * Writes the line of an answered request when `HTTP_SHOULD_LOG_ACCESS` is on: the method, the
   * route template, the path without its query, the status, the duration, the client's address
   * and the correlation id. Never the query, the headers or the bodies.
   */
  write(request: HttpRequest, route: string, reply: HttpReply, durationMs: number): void;
}

const log = logger.named('leyyo.http.Access');

class AccessLogImpl implements AccessLog {
  write(request: HttpRequest, route: string, reply: HttpReply, durationMs: number): void {
    if (!config.isLoaded || !config.get(AccessLogConfig).shouldLogAccess) {
      return;
    }
    const name = correlation.header;
    // The id the answer carries: the caller's, or the one made for the call.
    const given = name === undefined ? undefined : reply.headers[name];
    const correlationId = typeof given === 'string' ? given : undefined;
    log.info('http request', {
      method: request.method,
      route,
      path: request.path,
      status: reply.status,
      durationMs: Math.round(durationMs * 10) / 10,
      ...(request.ip === undefined ? {} : { ip: request.ip }),
      ...(correlationId === undefined ? {} : { correlationId }),
    });
  }
}

/** The access log of the HTTP server of the process. */
export const accessLog: AccessLog = new AccessLogImpl();
