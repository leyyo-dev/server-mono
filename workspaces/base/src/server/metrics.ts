import { metricFactory, testResets, type MetricCounter, type MetricHistogram } from '@leyyo/core';

/**
 * The Prometheus metrics of the HTTP requests a service answers, measured by the server itself,
 * whatever stands in front of it: `http_server_requests_total{method, route, status}` and
 * `http_server_request_duration_seconds{method, route}`. The route is its template, never the
 * concrete path; a request no route took (404, 405) has none (`route=""`, a label Prometheus leaves
 * out), and a method the server does not know is `_OTHER`, so a flood of made-up paths and
 * methods never adds series. The metrics are created through `metricFactory` of `@leyyo/core` at their first
 * use; nothing is measured until the application plugs a metrics package into the core.
 */
export interface HttpServerMetrics {
  /**
   * Whether a metrics package is plugged into the core (`metricFactory.isOn`): without one nothing
   * reads a measure, so the server takes none (no clock, no labels; prd.11). Asking creates the
   * metrics, as a measure does.
   */
  readonly isOn: boolean;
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

  get isOn(): boolean {
    // Created at their first use, as before: a metrics package plugged in later finds them.
    this._create();
    return metricFactory.isOn;
  }

  measured(method: string, route: string, status: number, seconds: number): void {
    const metrics = this._create();
    if (!metricFactory.isOn) {
      return;
    }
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
