import { config, correlation, deployment, logger } from '@leyyo/core';
import { ServerConfig } from '../config/server.config.ts';
import type { HttpReply } from './provider.ts';
import { FQN } from '../leyyo/namespace.ts';

/**
 * What the access log reads of a request (an `HttpRequest` is one): also a request no route took
 * has it, whatever its method.
 */
export interface AccessLogRequest {
  readonly method: string;
  /** The path without the query. */
  readonly path: string;
  /** The client's address as the framework reports it (`HttpRequest.ip`). */
  readonly ip?: string;
}

/** Writes the access log of the HTTP server: one `info` line of `leyyo.http.Access` per request. */
export interface AccessLog {
  /** Whether the access log is written (`SERVER_SHOULD_LOG_ACCESS`); off until the config is loaded. */
  readonly isOn: boolean;
  /**
   * Writes the line of an answered request when `SERVER_SHOULD_LOG_ACCESS` is on: the method, the
   * route template (none for a request no route took: 404, 405), the path without its query, the
   * status (also as `http.response.status_code`, so a log index finds every line of a status), the
   * duration, the client's address and the correlation id. Never the query, the
   * headers or the bodies.
   */
  write(
    request: AccessLogRequest,
    route: string | undefined,
    reply: HttpReply,
    durationMs: number,
  ): void;
}

const log = logger.named(FQN.of('Access'));

class AccessLogImpl implements AccessLog {
  get isOn(): boolean {
    return (
      config.isLoaded &&
      (config.get(ServerConfig).shouldLogAccess ?? deployment.environment === 'development')
    );
  }

  write(
    request: AccessLogRequest,
    route: string | undefined,
    reply: HttpReply,
    durationMs: number,
  ): void {
    if (!this.isOn) {
      return;
    }
    const name = correlation.header;
    // The id the answer carries: the caller's, or the one made for the call.
    const given = name === undefined ? undefined : reply.headers[name];
    const correlationId = typeof given === 'string' ? given : undefined;
    log.info('http request', {
      method: request.method,
      ...(route === undefined ? {} : { route }),
      path: request.path,
      status: reply.status,
      'http.response.status_code': reply.status,
      durationMs: Math.round(durationMs * 10) / 10,
      ...(request.ip === undefined ? {} : { ip: request.ip }),
      ...(correlationId === undefined ? {} : { correlationId }),
    });
  }
}

/** The access log of the HTTP server of the process. */
export const accessLog: AccessLog = new AccessLogImpl();
