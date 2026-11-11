import { testResets } from '@leyyo/core';

/** A counter of `@leyyo/app-infra`, as far as the server uses it. */
interface MetricCounter {
  inc(labels: Readonly<Record<string, string>>, value?: number): void;
}

/** A histogram of `@leyyo/app-infra`, as far as the server uses it. */
interface MetricHistogram {
  observe(labels: Readonly<Record<string, string>>, value: number): void;
}

/** The part of `metrics` of `@leyyo/app-infra` the server needs. */
export interface MetricFactory {
  createCounter(config: {
    name: string;
    help: string;
    labelNames: readonly string[];
  }): MetricCounter;
  createHistogram(config: {
    name: string;
    help: string;
    labelNames: readonly string[];
  }): MetricHistogram;
}

/**
 * The Prometheus metrics of the HTTP requests a service answers, measured by the server itself,
 * whatever stands in front of it: `http_server_requests_total{method, route, status}` and
 * `http_server_request_duration_seconds{method, route}`. The route is its template, never the
 * concrete path. Nothing is measured until `@leyyo/app-infra` attaches them.
 */
export interface HttpServerMetrics {
  /** Creates the metrics once; later calls do nothing. */
  attach(factory: MetricFactory): void;
  /** Counts an answered request by its status and records how long it took. */
  measured(method: string, route: string, status: number, seconds: number): void;
  /** Only for tests: forgets the metrics, so another factory can be attached. */
  $testReset(): void;
}

class HttpServerMetricsImpl implements HttpServerMetrics {
  private _requests: MetricCounter | undefined;
  private _duration: MetricHistogram | undefined;

  attach(factory: MetricFactory): void {
    if (this._requests !== undefined) {
      return;
    }
    this._requests = factory.createCounter({
      name: 'http_server_requests_total',
      help: 'HTTP requests the service answered, by route template and status',
      labelNames: ['method', 'route', 'status'],
    });
    this._duration = factory.createHistogram({
      name: 'http_server_request_duration_seconds',
      help: 'How long the service took to answer an HTTP request',
      labelNames: ['method', 'route'],
    });
  }

  measured(method: string, route: string, status: number, seconds: number): void {
    this._requests?.inc({ method, route, status: String(status) });
    this._duration?.observe({ method, route }, seconds);
  }

  $testReset(): void {
    this._requests = undefined;
    this._duration = undefined;
  }
}

/** The metrics of the HTTP requests of the process. */
export const httpServerMetrics: HttpServerMetrics = new HttpServerMetricsImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.http-server.metrics', () => {
  httpServerMetrics.$testReset();
});
