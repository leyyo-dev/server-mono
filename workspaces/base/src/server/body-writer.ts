import type { AnyClass } from '@leyyo/core';
import type { HttpMethod } from '@leyyo/common-http';
import type { HttpErrorFilter } from './error-filters.ts';

/** A route of the HTTP server, as a body writer sees it when the server mounts it. */
export interface HttpBodyWriterRoute {
  /** The controller. */
  readonly owner: AnyClass;
  /** The method of the controller that serves the route. */
  readonly member: string;
  /** The HTTP method of the route. */
  readonly method: HttpMethod;
  /** The full path of the route: `/orders/:orderId`. */
  readonly path: string;
  /** Whether the route declares its answer with `@Output`. */
  readonly hasOutput: boolean;
}

/** What a body writer answers: the text or the bytes, and their media type. */
export interface HttpWrittenBody {
  readonly body: string | Uint8Array;
  readonly contentType: string;
}

/**
 * Writes the answer of a route in a form other than JSON (an HTML page of `@Render` of
 * `@leyyo/server-render`): it gets the body the API would send as JSON (after `@Output`, the
 * response pipes and serialization) in the context of the call, so helpers read the call's
 * language and fields.
 */
export interface HttpBodyWriter {
  /**
   * The answer of the body, synchronously; a thrown error is answered as the call's error.
   * @param body The body after `@Output`; `undefined` when the handler answered nothing.
   */
  write(body: unknown): HttpWrittenBody;
  /**
   * Error filters of the route that come with the writer (an error page), asked after the route's
   * own (`@ErrorFilter`) and before the application's.
   */
  readonly filters?: readonly HttpErrorFilter[];
}

/** Gives the writer of a route, or `undefined` when the route answers JSON. */
export type HttpBodyWriterResolver = (route: HttpBodyWriterRoute) => HttpBodyWriter | undefined;

/**
 * The body writers of the HTTP server: a package that answers some routes in another form adds
 * its resolver when it is imported (`@leyyo/server-render`), so `@leyyo/server` knows no form
 * but JSON and needs none of their packages (the leyyo motto: a thin core, growing edges).
 */
export interface HttpBodyWriters {
  /** Adds a resolver; the server asks the resolvers in the order added, the first writer wins. */
  add(resolver: HttpBodyWriterResolver): void;
  /** The writer of a route, asked once when the server mounts it. */
  of(route: HttpBodyWriterRoute): HttpBodyWriter | undefined;
  /** Forgets the resolvers. Only for tests. */
  $testReset(): void;
}

class HttpBodyWritersImpl implements HttpBodyWriters {
  private _resolvers: HttpBodyWriterResolver[] = [];

  add(resolver: HttpBodyWriterResolver): void {
    if (!this._resolvers.includes(resolver)) {
      this._resolvers.push(resolver);
    }
  }

  of(route: HttpBodyWriterRoute): HttpBodyWriter | undefined {
    for (const resolver of this._resolvers) {
      const writer = resolver(route);
      if (writer !== undefined) {
        return writer;
      }
    }
    return undefined;
  }

  $testReset(): void {
    this._resolvers = [];
  }
}

/** The body writers of the HTTP server. */
export const httpBodyWriters: HttpBodyWriters = new HttpBodyWritersImpl();
