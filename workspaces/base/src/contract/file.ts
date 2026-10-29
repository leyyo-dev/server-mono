import { defineType, type WalkContext } from '@leyyo/core';

/**
 * A file of a multipart request, in the shape of the web's `Blob`/`File`: a browser's `File`
 * and Node's global `File` are `HttpFile`s, so the client sends them as they are, and the
 * server hands its uploads over in the same shape.
 */
export interface HttpFile {
  /** The file name the client sent. */
  readonly name: string;
  /** The media type, e.g. `image/png`; `''` when unknown. */
  readonly type: string;
  readonly size: number;
  /** The whole content; read it only when it fits in memory. */
  arrayBuffer(): Promise<ArrayBuffer>;
  /** The content as a stream. */
  stream(): ReadableStream<Uint8Array>;
}

/** Whether a value has the shape of an `HttpFile`. */
export function isHttpFile(value: unknown): value is HttpFile {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const file = value as Record<string, unknown>;
  return (
    typeof file['name'] === 'string' &&
    typeof file['type'] === 'string' &&
    typeof file['size'] === 'number' &&
    typeof file['arrayBuffer'] === 'function' &&
    typeof file['stream'] === 'function'
  );
}

defineType({
  name: 'leyyo.http.HttpFile',
  apply: (value: unknown, _args, ctx: WalkContext) =>
    isHttpFile(value) ? value : ctx.fail('leyyo.http.HttpFile', value),
  // A file is never written to logs, only what describes it.
  mask: (value: unknown) =>
    isHttpFile(value) ? { name: value.name, type: value.type, size: value.size } : value,
});
