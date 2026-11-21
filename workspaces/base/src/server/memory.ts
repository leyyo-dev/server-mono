import type { ProviderFactory } from '@leyyo/core';
import type { HttpFile, HttpMethod } from '@leyyo/common-http';
import { HttpFunctionProvider } from './function.ts';
import { HttpServerSetup, type HttpReply, type HttpServerSetupOptions } from './provider.ts';
import { parseQuery } from './router.ts';

/** A request given to `MemoryHttpProvider.inject`; the parts left out are empty. */
export interface InjectedRequest {
  readonly method: HttpMethod;
  /** The path with an optional query string: `/orders?limit=5`. */
  readonly path: string;
  readonly query?: Readonly<Record<string, string | readonly string[]>>;
  /** Header names in any case. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: unknown;
  readonly files?: Readonly<Record<string, readonly HttpFile[]>>;
  /** The address the connection comes from (`HttpRequest.ip`), e.g. a proxy's; none by default. */
  readonly ip?: string;
}

/** The setup of `MemoryHttpProvider`. */
export class MemoryHttpSetup extends HttpServerSetup<MemoryHttpProvider> {}

/**
 * An HTTP server without a network, for tests: `inject` answers a request through the same
 * routes, input pipeline and answers as a real server; `listen` and `close` do nothing.
 */
export class MemoryHttpProvider extends HttpFunctionProvider {
  readonly native = undefined;

  /** The setup of an in-memory HTTP server: `.http(...)`, `.attach()`. */
  static create(name?: string): MemoryHttpSetup {
    const factory: ProviderFactory<MemoryHttpProvider, HttpServerSetupOptions> = (o, n) =>
      new MemoryHttpProvider(n, o);
    return new MemoryHttpSetup(name, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<HttpServerSetupOptions>) {
    super('memory', name, options.http);
  }

  /** Tests stream from routes whose streams end; no warning. */
  protected override readonly shouldWarnOfBufferedStreams: boolean = false;

  /** Answers a request without a network. */
  inject(request: InjectedRequest): Promise<HttpReply> {
    const [path = '/', search = ''] = request.path.split('?', 2);
    return this.dispatch({
      method: request.method,
      path,
      query: { ...parseQuery(search), ...request.query },
      headers: Object.fromEntries(
        Object.entries(request.headers ?? {}).map(([key, value]) => [key.toLowerCase(), value]),
      ),
      body: request.body,
      files: request.files ?? {},
      ...(request.ip === undefined ? {} : { ip: request.ip }),
    });
  }
}
