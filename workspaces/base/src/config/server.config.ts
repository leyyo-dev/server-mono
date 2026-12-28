import { Alias, Config, Field, Port } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The longest timer Node.js runs as given (2^31 - 1 ms); a longer one fires after 1 ms. */
export const MAX_TIMER_MS = 2_147_483_647;

/** The HTTP server (`SERVER_*`); the maintenance switch is `MaintenanceConfig` (`SERVER_MAINTENANCE_*`). */
@Config(FQN, {
  prefix: 'SERVER',
  validate: (values) => {
    const isTimer = (ms: unknown): boolean =>
      ms === undefined ||
      (typeof ms === 'number' && Number.isSafeInteger(ms) && ms >= 0 && ms <= MAX_TIMER_MS);
    const isSize = (bytes: unknown): boolean =>
      bytes === undefined ||
      (typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes >= 0);
    return (
      isTimer(values['streamWriteStallMs']) &&
      isTimer(values['eventStreamWriteStallMs']) &&
      isTimer(values['loopHoldWarnMs']) &&
      isSize(values['eventStreamMaxQueuedBytes'])
    );
  },
})
export class ServerConfig {
  /**
   * `SERVER_PORT`, else `PORT` (the key Kubernetes, Cloud Run and most platforms set): the port
   * the server listens on, 1 to 65535; 8040 by default. `.http({ port })` of the setup wins over
   * it (0 there picks a free port).
   */
  @Field('leyyo.core.Integer')
  @Port()
  @Alias('PORT')
  port = 8040;
  /**
   * `SERVER_INTERNAL_PORT`: a second port for the internal routes (the probes and metrics of
   * `@leyyo/app-infra`, `@Controller({ isInternal: true })`), served there and no longer on the main
   * port, so the Service of the pod opens the main port only and the probes are never reached
   * from outside. Unset, the default: one port serves everything. A platform with one entry point
   * (a function, an edge, fetch) answers 404 for them while it is set. `.http({ internalPort })` of
   * the setup wins over it.
   */
  @Field('leyyo.core.Integer | undefined')
  @Port()
  internalPort: number | undefined;
  /**
   * `SERVER_IS_BAGGAGE_TRUSTED`: whether the server trusts its network, so it takes the context
   * fields of the incoming W3C `baggage` header of every caller, token or not
   * (`propagation.fromInbound`). Without it a call's baggage is taken only when its token is a
   * machine token (`@RequireM2m` of `@leyyo/security`, `propagation.trustCaller`); a user's
   * token or none is outside, whatever the network. Unset, `PROPAGATION_TRUSTED_KINDS` of
   * `@leyyo/core` decides (none by default). Turn it on only where every caller that can reach
   * the server is a service (a mesh that admits only them). `.http({ isBaggageTrusted })` of the
   * setup wins over it.
   */
  @Field('boolean | undefined')
  isBaggageTrusted: boolean | undefined;
  /**
   * `SERVER_SHOULD_LOG_ACCESS`: whether the server writes an access log line per answered request.
   * When not set, on in `development` (`deployment.environment` of leyyo/core, nvl-1051), where a
   * developer reads the status of every call, and off elsewhere, as what stands in front of the
   * service (an Ingress, a gateway, a load balancer) often writes one already; off in `test` too,
   * so the logs of the tests stay as they are. The older key `HTTP_SHOULD_LOG_ACCESS` is still read
   * when the new one is not set.
   */
  @Field('boolean | undefined')
  @Alias('HTTP_SHOULD_LOG_ACCESS')
  shouldLogAccess: boolean | undefined = undefined;
  /**
   * `SERVER_STREAM_WRITE_STALL_MS`: the longest time a streamed answer (server-sent events,
   * NDJSON, a multipart answer, a file, gRPC-Web) may wait for its client to take more bytes, its
   * socket's buffer full (backpressure, no `drain`); past it the stream is stopped and the socket
   * destroyed, so a client that stops reading cannot hold the stream, its producer and its memory.
   * The time the stream waits for its own next item never counts. 60 seconds by default; `0`
   * turns the limit off; at most 2147483647. `.http({ streamWriteStallMs })` of the setup wins
   * over it.
   */
  @Field('leyyo.core.Integer')
  streamWriteStallMs = 60_000;
  /**
   * `SERVER_EVENT_STREAM_WRITE_STALL_MS`: the same limit for server-sent events
   * (`text/event-stream`), 5 seconds by default: an event source nobody can pause (a shared
   * ticker) queues every event for a reader that stopped, so a stalled reader is freed sooner than
   * a download (server-535). The smaller of the two limits wins; `0` leaves event streams to
   * `streamWriteStallMs`. `.http({ eventStreamWriteStallMs })` of the setup wins over it.
   */
  @Field('leyyo.core.Integer')
  eventStreamWriteStallMs = 5_000;
  /**
   * `SERVER_EVENT_STREAM_MAX_QUEUED_BYTES`: the most bytes of server-sent events
   * (`text/event-stream`) the server holds for a reader that falls behind, 1 MiB by default. An
   * event stream is read ahead into a queue of the server while its client's socket is full, so
   * events of a source nobody can pause (a shared ticker) pile up where the server counts them, not
   * in the producer; past the limit the reader is cut (the stream stopped, the socket destroyed),
   * as NestJS does with its limit per reader (server-566). `eventStreamWriteStallMs` still frees a
   * reader that reads nothing of a slow source. `0` turns the queue off: backpressure holds the
   * producer, as for every other stream. `.http({ eventStreamMaxQueuedBytes })` of the setup wins
   * over it.
   */
  @Field('leyyo.core.Integer')
  eventStreamMaxQueuedBytes = 1_048_576;
  /**
   * `SERVER_LOOP_HOLD_WARN_MS`: while the server listens, a warning
   * (`the event loop was held`) is logged when one synchronous piece of work held the event loop
   * this long or longer, with the routes running then (server-526); every other call, health
   * probes too, waited that long. 1 second by default; `0` turns the watch off.
   */
  @Field('leyyo.core.Integer')
  loopHoldWarnMs = 1000;
  /**
   * `SERVER_SHOULD_WARM_UP`: whether the server makes, once it listens, what the first call of
   * each loaded route would make: the controller and what it injects (a singleton), and the types
   * of its record in `types.json` (server-537). One route per turn of the event loop, so a request
   * that comes meanwhile waits for one route at most; a failure is left for the first call. When
   * not set, on outside `development` and `test` (`deployment.environment` of leyyo/core, nvl-1055):
   * a service that serves long pays that work before its first calls, as NestJS makes its providers
   * at bootstrap, while a developer machine keeps the faster start. A function platform never
   * listens, so its first request makes them either way. The routes of a `@Lazy()` controller not
   * loaded yet are left alone.
   */
  @Field('boolean | undefined')
  shouldWarmUp: boolean | undefined = undefined;
  /**
   * `SERVER_SHOULD_CLOSE_UNSECURED_ROUTES`: whether a route with neither security nor `@Public` is
   * closed in production and staging (`DEPLOY_ENV`, else `NODE_ENV`; it answers a developer error,
   * 500), on by default; `false` keeps it open there too, with the warning only
   * (`leyyo.server.route.unsecured`), as in every other environment.
   */
  @Field('boolean')
  shouldCloseUnsecuredRoutes = true;
  /**
   * `SERVER_UPLOAD_TEMP_DIR`: the folder of the temp files of uploads (`uploadStorage` `'temp'`
   * or a spill threshold); `os.tmpdir()` when unset. On Kubernetes an `emptyDir` volume mounted
   * there, counted in the pod's `ephemeral-storage` limit; on Lambda it is `/tmp`. Files are named
   * `leyyo-upload-<pid>-<random>` with mode 0600; what a crash left is removed at start.
   */
  @Field('string | undefined')
  uploadTempDir: string | undefined;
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
