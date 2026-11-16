import { metricFactory, testResets, type MetricCounter, type MetricHistogram } from '@leyyo/core';

/**
 * The Prometheus metrics of the HTTP requests a service answers, measured by the server itself,
 * whatever stands in front of it: `http_server_requests_total{method, route, status}` and
 * `http_server_request_duration_seconds{method, route}`. The route is its template, never the
 * concrete path. The metrics are created through `metricFactory` of `@leyyo/core` at their first
 * use; nothing is measured until the application plugs a metrics package into the core.
 */
export interface HttpServerMetrics {
  /**
   * Does nothing: the metrics are created through `metricFactory` of `@leyyo/core`, which the
   * metrics package plugs itself into. Kept for one release, for the infra packages that still call
   * it.
   * @deprecated Remove the call; nothing needs to be attached.
   */
  attach(factory: unknown): void;
  /** Counts an answered request by its status and records how long it took. */
  measured(method: string, route: string, status: number, seconds: number): void;
  /** Only for tests: forgets the metrics; they are created again at their first use. */
  $testReset(): void;
}

/** The metrics, once created. */
interface HttpServerMetricSet {
  readonly requests: MetricCounter;
  readonly duration: MetricHistogram;
}

class HttpServerMetricsImpl implements HttpServerMetrics {
  private _metrics: HttpServerMetricSet | undefined;

  attach(): void {
    // Nothing to attach: the metrics reach the metrics package through metricFactory.
  }

  measured(method: string, route: string, status: number, seconds: number): void {
    const metrics = this._create();
    metrics.requests.inc({ method, route, status: String(status) });
    metrics.duration.observe({ method, route }, seconds);
  }

  $testReset(): void {
    this._metrics = undefined;
  }

  /** Creates the metrics in `metricFactory` once. */
  private _create(): HttpServerMetricSet {
    this._metrics ??= {
      requests: metricFactory.createCounter({
        name: 'http_server_requests_total',
        help: 'HTTP requests the service answered, by route template and status',
        labelNames: ['method', 'route', 'status'],
      }),
      duration: metricFactory.createHistogram({
        name: 'http_server_request_duration_seconds',
        help: 'How long the service took to answer an HTTP request',
        labelNames: ['method', 'route'],
      }),
    };
    return this._metrics;
  }
}

/** The metrics of the HTTP requests of the process. */
export const httpServerMetrics: HttpServerMetrics = new HttpServerMetricsImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.http-server.metrics', () => {
  httpServerMetrics.$testReset();
});
