import { type AnyClass, builtin, registry } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

const streamBodyDef = builtin(FQN.of('StreamBody'), () =>
  registry.define<true, 'class' | 'method'>({
    fqn: FQN.of('StreamBody'),
    targets: ['class', 'method'],
    contexts: ['http'],
    tags: ['http'],
  }),
);

/**
 * The routes of a controller (on the class) or one route (on the method) take a body that is no
 * form, no JSON and no text as a stream: `HttpRequest.bodyStream` hands it on as it arrives,
 * within the server's `bodyLimitBytes`, and `body` and `rawBody` stay unset, so a large body (a
 * file sent as the body, a tus chunk) is never held whole (file-234). Forms, JSON and text are
 * read whole as on every route. A lazy controller not loaded yet reads its bodies whole; its
 * handler then gets `body` (bytes) instead of `bodyStream`.
 */
export const StreamBody = streamBodyDef.factory(() => streamBodyDef.decorate(true));

/**
 * Reads `@StreamBody` of the routes.
 * @internal
 */
export interface StreamBodyReader {
  /** Whether `@StreamBody` stands on the route `member` of `cls` or on `cls`. */
  isStreamed(cls: AnyClass, member: string): boolean;
}

class StreamBodyReaderImpl implements StreamBodyReader {
  isStreamed(cls: AnyClass, member: string): boolean {
    return registry
      .decoratorsOf(cls, { def: streamBodyDef })
      .some((e) => e.member === member || e.member === undefined);
  }
}

/**
 * The reader of `@StreamBody`.
 * @internal
 */
export const streamBodyReader: StreamBodyReader = new StreamBodyReaderImpl();
