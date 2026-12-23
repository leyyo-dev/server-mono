import { DeveloperError, testResets } from '@leyyo/core';
import type { HttpServerProvider } from './provider.ts';

/**
 * Tells `HttpServerHost` of an HTTP server attached after it mounted the routes (inside a ready
 * hook that runs after it, or while the application runs), so a server that would never be
 * mounted and would never listen is refused where it is attached (record-39). Only
 * `@leyyo/server` uses it.
 * @internal
 */
export interface HttpServerAttachWatch {
  /** Adds who is told of a server attached from now on; a host, at the end of its mount. */
  watch(listener: (server: HttpServerProvider) => void): void;
  /** Ends the watch of a listener; its host when it stops. */
  unwatch(listener: (server: HttpServerProvider) => void): void;
  /** Tells the listeners of an attached server; the area calls it. Nothing without one. */
  added(server: HttpServerProvider): void;
  /**
   * The refusal of a server attached after `host` mounted the routes: it would have no route and
   * would never listen.
   */
  late(server: HttpServerProvider, host: string): DeveloperError;
  /** Ends every watch. Only for tests. */
  $testReset(): void;
}

class HttpServerAttachWatchImpl implements HttpServerAttachWatch {
  private _listeners: ((server: HttpServerProvider) => void)[] = [];

  watch(listener: (server: HttpServerProvider) => void): void {
    if (!this._listeners.includes(listener)) {
      this._listeners.push(listener);
    }
  }

  unwatch(listener: (server: HttpServerProvider) => void): void {
    this._listeners = this._listeners.filter((l) => l !== listener);
  }

  added(server: HttpServerProvider): void {
    for (const listener of this._listeners) {
      listener(server);
    }
  }

  late(server: HttpServerProvider, host: string): DeveloperError {
    const setup = `${server.constructor.name}.create()`;
    return new DeveloperError(
      'leyyo.http.late-server',
      `The HTTP server ${server.label} is attached after ${host} mounted the routes; it would have no route and would never listen`,
      {
        server: server.label,
        host,
        hint: 'The routes go to the HTTP server once, when the application gets ready: the controllers, and what other packages add then (the API documents, the WebSocket upgrades, gRPC-Web, the infra endpoints). A server attached later would come up without them, so it is not mounted late.',
        fix: `Attach it before the application starts or in a bootstrap hook: ${setup}.attach();`,
      },
    );
  }

  $testReset(): void {
    this._listeners = [];
  }
}

/**
 * The watch of an HTTP server attached after the host mounted the routes.
 * @internal
 */
export const httpServerAttachWatch: HttpServerAttachWatch = new HttpServerAttachWatchImpl();

// Back to the start in a test: a host of an earlier test never refuses what a later one attaches.
testResets.register('leyyo.http-server.attach-watch', () => {
  httpServerAttachWatch.$testReset();
});
