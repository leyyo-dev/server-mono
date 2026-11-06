import { Readable, pipeline, type Writable } from 'node:stream';
import { BaseError } from '@leyyo/core';
import { errorReply } from './errors.ts';
import type { HttpReply } from './provider.ts';

/** How a stream goes out: server-sent events or newline-delimited JSON. */
export type StreamFormat = 'sse' | 'ndjson';

/** The answer of a handler that returned an async iterable, ready to be written. */
export interface HttpReplyStream {
  readonly format: StreamFormat;
  /** `text/event-stream` or `application/x-ndjson`, with the charset. */
  readonly contentType: string;
  /**
   * The encoded text, one chunk per item. An SSE stream ends a failure with an `error` event; an
   * NDJSON stream throws it, and the provider aborts the answer.
   */
  readonly chunks: AsyncIterable<string>;
}

const CONTENT_TYPES: Readonly<Record<StreamFormat, string>> = {
  sse: 'text/event-stream; charset=utf-8',
  ndjson: 'application/x-ndjson; charset=utf-8',
};

/** The format a media type names, or `undefined` for another one. */
function formatOfType(type: string | undefined): StreamFormat | undefined {
  const base = type?.split(';', 1)[0]?.trim().toLowerCase();
  if (base === 'text/event-stream') {
    return 'sse';
  }
  if (base === 'application/x-ndjson' || base === 'application/jsonl') {
    return 'ndjson';
  }
  return undefined;
}

/**
 * The format of a stream: the handler's own (`setContentType('text/event-stream')`), else the
 * client's `Accept` (`text/event-stream` of `EventSource`), else NDJSON.
 */
export function streamFormatOf(accept: string | undefined, contentType?: string): StreamFormat {
  const own = formatOfType(contentType);
  if (own !== undefined) {
    return own;
  }
  const asked = (accept ?? '').split(',').map((part) => formatOfType(part));
  return asked.includes('sse') ? 'sse' : 'ndjson';
}

/** The items of a handler's stream, encoded in a format, with its media type. */
export function encodeStream(items: AsyncIterable<unknown>, format: StreamFormat): HttpReplyStream {
  return { format, contentType: CONTENT_TYPES[format], chunks: encode(items, format) };
}

/**
 * One chunk per item: `data: <json>` and a blank line for SSE, a JSON line for NDJSON.
 * @yields {string} The text of each item.
 */
async function* encode(
  items: AsyncIterable<unknown>,
  format: StreamFormat,
): AsyncGenerator<string> {
  try {
    for await (const item of items) {
      const json = JSON.stringify(item ?? null);
      yield format === 'sse' ? `data: ${json}\n\n` : `${json}\n`;
    }
  } catch (e) {
    if (format === 'ndjson') {
      throw e;
    }
    // The status is gone already; the client learns of the failure from the last event.
    yield `event: error\ndata: ${JSON.stringify(errorReply(BaseError.cast(e)).body)}\n\n`;
  }
}

/**
 * Writes a stream to a Node.js writable (a `ServerResponse`) as its items come; a failing NDJSON
 * stream aborts it, and a client that goes away stops the handler's stream (`return()`).
 */
export function pipeStream(stream: HttpReplyStream, target: Writable): void {
  pipeline(Readable.from(stream.chunks, { objectMode: false }), target, () => undefined);
}

/**
 * A stream read to its end as one text answer, for platforms that cannot send an answer in parts
 * (function platforms, `dispatch`); a failing NDJSON stream answers its error instead.
 */
export async function bufferReply(reply: HttpReply): Promise<HttpReply> {
  if (reply.stream === undefined) {
    return reply;
  }
  let text = '';
  try {
    for await (const chunk of reply.stream.chunks) {
      text += chunk;
    }
  } catch (e) {
    return errorReply(BaseError.cast(e));
  }
  return {
    status: reply.status,
    headers: reply.headers,
    body: text,
    contentType: reply.stream.contentType,
  };
}
