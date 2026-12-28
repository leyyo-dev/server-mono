import type { IncomingMessage } from 'node:http';
import type { Writable } from 'node:stream';
import { DeveloperError, logger } from '@leyyo/core';
import { EVENT_STREAM_DEFAULTS, type EventStreamOptions } from '@leyyo/common-http';
import { errorReply } from './errors.ts';
import { StreamBufferTimeoutError } from './errors/stream-buffer-timeout.error.ts';
import { StreamBufferTooLargeError } from './errors/stream-buffer-too-large.error.ts';
import type { HttpReply } from './provider.ts';
import { FQN } from '../leyyo/namespace.ts';

const log = logger.named(FQN.of('ReplyStream'));

/**
 * How a stream goes out: server-sent events or newline-delimited JSON, which the server writes
 * from a handler's items, `multipart/mixed`, which a package writes itself (the parts of a
 * GraphQL answer with `@defer`), or `bytes`, the content of a file read as it is written (a static
 * file, or the chunks of a handler with its own media type: `byteStream`).
 */
export type StreamFormat = 'sse' | 'ndjson' | 'multipart' | 'bytes';

/**
 * The body of the `error` event of a failing SSE stream: the error answered through the error
 * filters in the call's context (`errorReply` with `isStreamEvent`).
 */
export type StreamErrorAnswer = (thrown: unknown) => unknown;

/** The answer of a handler that returned an async iterable, ready to be written. */
export interface HttpReplyStream {
  readonly format: StreamFormat;
  /** `text/event-stream` or `application/x-ndjson`, with the charset; a file's own type. */
  readonly contentType: string;
  /**
   * The encoded text, one chunk per item. An SSE stream ends a failure with an `error` event; an
   * NDJSON stream throws it, and the provider aborts the answer.
   */
  readonly chunks: AsyncIterable<string | Uint8Array>;
  /**
   * Stops the handler's items at once (`return()` of their iterator), for a shutdown that cannot
   * wait for the stream to end; the server's own streams have it, a package's may not.
   */
  readonly stop?: () => void;
  /**
   * The longest time the stream waits for its client to take more bytes (`streamWriteStallMs` of
   * the provider, which sets it); `undefined` or `0` is no limit. See `guardStall`.
   */
  readonly writeStallMs?: number;
  /**
   * The most bytes read ahead for a client whose socket is full (`eventStreamMaxQueuedBytes` of
   * the provider, server-sent events only); past it the reader is cut. `undefined` or `0` reads
   * nothing ahead: backpressure holds the producer. See `guardStall`.
   */
  readonly maxQueuedBytes?: number;
  /**
   * The events come whether they are asked for or not (`@EventStream({ source: 'push' })`): only
   * then does the provider set `maxQueuedBytes` (server-572).
   */
  readonly isPush?: boolean;
  /** The route of the stream (`GET /ticks`): the hint of a stalled pull stream is given once per route. */
  readonly route?: string;
  /** The option that set `writeStallMs`, named in the warning of a cut stream. */
  readonly writeStallOption?: 'streamWriteStallMs' | 'eventStreamWriteStallMs';
  /**
   * Runs work of the stream in the context of its call, so the log lines of its failure and its
   * stall carry the call's correlation id: a provider writes the stream after the call returned,
   * from the socket's events (server-543). The server's own streams have it.
   */
  readonly runInCall?: (work: () => void) => void;
}

/** The routes whose stalled pull stream was hinted in this process (bounded by the routes). */
const pullHinted = new Set<string>();

/**
 * The source of an event stream and a hint in the warning of its stall (vs-nestjs, 2026-12-11):
 * what waits inside the handler is not counted by the server, so the line says where to look.
 */
function stallHintOf(
  stream: {
    readonly writeStallOption?: string;
    readonly isPush?: boolean;
    readonly route?: string;
  },
  maxQueuedBytes: number,
): Readonly<Record<string, string>> {
  if (stream.writeStallOption !== 'eventStreamWriteStallMs') {
    return {};
  }
  if (stream.isPush !== true) {
    // Once per route: every stalled stream of a route would repeat it, also a generator that
    // keeps nothing, and the server cannot tell them apart (vs-nestjs, nvl-t941); another route
    // that forgot `source: 'push'` is still told.
    const route = stream.route ?? '';
    if (pullHinted.has(route)) {
      return { eventSource: 'pull' };
    }
    pullHinted.add(route);
    return {
      eventSource: 'pull',
      hint: 'A pull stream holds its producer while the client reads nothing; a handler that keeps events of its own meanwhile (a shared ticker, a subscription) grows unseen here: declare it @EventStream({ source: "push" }) so eventStreamMaxQueuedBytes bounds it.',
    };
  }
  return maxQueuedBytes > 0
    ? { eventSource: 'push' }
    : {
        eventSource: 'push',
        hint: 'eventStreamMaxQueuedBytes is 0: the events of this push stream wait in the handler without a bound until this cut; set SERVER_EVENT_STREAM_MAX_QUEUED_BYTES to cut a reader that falls behind sooner.',
      };
}

const CONTENT_TYPES: Readonly<Record<'sse' | 'ndjson', string>> = {
  sse: 'text/event-stream; charset=utf-8',
  ndjson: 'application/x-ndjson; charset=utf-8',
};

/** The format a media type names, or `undefined` for another one. */
function formatOfType(
  type: string | undefined,
): Exclude<StreamFormat, 'multipart' | 'bytes'> | undefined {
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
export function streamFormatOf(
  accept: string | undefined,
  contentType?: string,
): Exclude<StreamFormat, 'multipart' | 'bytes'> {
  const own = formatOfType(contentType);
  if (own !== undefined) {
    return own;
  }
  const asked = (accept ?? '').split(',').map((part) => formatOfType(part));
  return asked.includes('sse') ? 'sse' : 'ndjson';
}

/**
 * Whether a handler's own media type is one the server encodes items in (server-sent events,
 * NDJSON); any other one (`text/csv`, `application/zip`, ...) answers the handler's bytes as they
 * are (`byteStream`).
 */
export function isItemStreamType(contentType: string | undefined): boolean {
  return formatOfType(contentType) !== undefined;
}

/**
 * The chunks of a handler that answers bytes as they are read: a file, a zip, an export of rows,
 * never held in memory as a whole. Its items are `Uint8Array`s (a `Buffer`, the chunks of a Node.js
 * `Readable` or of a web `ReadableStream`) or strings, written as UTF-8; anything else ends the
 * stream with the developer error `leyyo.http.byte-stream-item`, and the provider aborts the
 * answer, as for a failing NDJSON stream. `stop` ends the handler's items at once (`return()`).
 * @param items - The async iterable the handler returned.
 * @param contentType - The handler's own media type (`setContentType`, `@Download`).
 * @param where - The route, for the error of a wrong item.
 */
export function byteStream(
  items: AsyncIterable<unknown>,
  contentType: string,
  where: string,
): HttpReplyStream {
  const iterator = items[Symbol.asyncIterator]();
  return {
    format: 'bytes',
    contentType,
    chunks: bytesOf(iterator, where),
    stop: () => {
      // Never awaited: an iterator waiting for an item finishes its return() only after it.
      void Promise.resolve(iterator.return?.()).catch(() => undefined);
    },
  };
}

/**
 * The items of a byte stream, each checked; an empty chunk is skipped.
 * @yields {string | Uint8Array} Each chunk as the handler gave it.
 */
async function* bytesOf(
  iterator: AsyncIterator<unknown>,
  where: string,
): AsyncGenerator<string | Uint8Array> {
  // Ended by the items themselves (their end or their error); otherwise they are stopped.
  let isDone = false;
  try {
    for (;;) {
      let step: IteratorResult<unknown>;
      try {
        step = await iterator.next();
      } catch (e) {
        isDone = true;
        throw e;
      }
      if (step.done === true) {
        isDone = true;
        return;
      }
      const chunk = step.value;
      if (typeof chunk !== 'string' && !(chunk instanceof Uint8Array)) {
        throw new DeveloperError(
          'leyyo.http.byte-stream-item',
          `${where} streams bytes, but one of its items is neither bytes nor text`,
          {
            target: where,
            itemType: chunk === null ? 'null' : typeof chunk,
            hint: 'A route with its own media type (setContentType, @Download) that returns an async iterable answers its items as the bytes of the body.',
            fix: 'Yield Uint8Array (Buffer) or string chunks, or leave the media type out to stream the items as NDJSON.',
          },
        );
      }
      if (chunk.length > 0) {
        yield chunk;
      }
    }
  } finally {
    if (!isDone) {
      // The client went away, or an item was wrong: the handler's stream stops.
      void Promise.resolve(iterator.return?.()).catch(() => undefined);
    }
  }
}

/**
 * The items of a handler's stream, encoded in a format, with its media type; an SSE stream with
 * the options of `@EventStream` (ids, the event name, `retry:`) and a keep-alive comment after
 * `keepAliveMs` without an event (15 seconds by default).
 * @see HTML Living Standard (Server-Sent Events)
 */
export function encodeStream(
  items: AsyncIterable<unknown>,
  format: Exclude<StreamFormat, 'multipart' | 'bytes'>,
  options: EventStreamOptions = {},
  answerError: StreamErrorAnswer = (e) => errorReply(e, { isStreamEvent: true }).body,
): HttpReplyStream {
  const iterator = items[Symbol.asyncIterator]();
  return {
    format,
    contentType: CONTENT_TYPES[format],
    chunks: encode(iterator, format, options, answerError),
    stop: () => {
      // Never awaited: an iterator waiting for an item finishes its return() only after it.
      void Promise.resolve(iterator.return?.()).catch(() => undefined);
    },
  };
}

/**
 * The first chunk of an SSE stream without `retry:`: a comment, ignored by every reader, written at
 * once so the head of the answer is too.
 * @see HTML Living Standard (Server-Sent Events, 9.2.6: a line that starts with a colon)
 */
const OPEN_COMMENT = ': open\n\n';

/** A value of an SSE field: one line, without the characters that would end it. */
function lineOf(value: unknown): string {
  return String(value).replace(/[\r\n\0]/g, '');
}

/** One event: its id (a field of the item), its name and its data. */
function eventOf(item: unknown, options: EventStreamOptions): string {
  const id =
    options.id === undefined || typeof item !== 'object' || item === null
      ? undefined
      : (item as Record<string, unknown>)[options.id];
  return [
    ...(id === undefined || id === null ? [] : [`id: ${lineOf(id)}`]),
    ...(options.event === undefined ? [] : [`event: ${options.event}`]),
    `data: ${JSON.stringify(item ?? null)}`,
    '',
    '',
  ].join('\n');
}

/**
 * One chunk per item: `data: <json>` and a blank line for SSE, a JSON line for NDJSON.
 * @yields {string} The text of each item.
 */
async function* encode(
  iterator: AsyncIterator<unknown>,
  format: Exclude<StreamFormat, 'multipart' | 'bytes'>,
  options: EventStreamOptions,
  answerError: StreamErrorAnswer,
): AsyncGenerator<string> {
  const keepAliveMs =
    format === 'sse' ? (options.keepAliveMs ?? EVENT_STREAM_DEFAULTS.keepAliveMs) : undefined;
  // Ended by the items themselves (their end or their error); otherwise they are stopped.
  let isDone = false;
  let pending: Promise<IteratorResult<unknown>> | undefined;
  try {
    if (format === 'sse') {
      // The first chunk goes out at once, so the head of the answer does too (status, headers):
      // a reader knows the feed is open before its first event, as with NestJS, which flushes
      // the head (nvl-1060). A comment, which every reader ignores, when there is no `retry:`.
      yield options.retryMs === undefined ? OPEN_COMMENT : `retry: ${String(options.retryMs)}\n\n`;
    }
    pending = iterator.next();
    for (;;) {
      let step: IteratorResult<unknown> | undefined;
      try {
        step = await nextOrTick(pending, keepAliveMs);
      } catch (e) {
        isDone = true;
        throw e;
      }
      if (step === undefined) {
        // Nothing for a while: a comment keeps proxies from closing the answer.
        yield ': keep-alive\n\n';
        continue;
      }
      if (step.done === true) {
        isDone = true;
        return;
      }
      yield format === 'sse'
        ? eventOf(step.value, options)
        : `${JSON.stringify(step.value ?? null)}\n`;
      pending = iterator.next();
    }
  } catch (e) {
    if (format === 'ndjson') {
      throw e;
    }
    // The status is gone already; the client learns of the failure from the last event, whose
    // data the error filters may give (server-315).
    yield errorEventOf(answerError(e));
  } finally {
    if (!isDone) {
      // The client went away (a return or a throw from the writer): the handler's stream stops;
      // never awaited, it may wait for an item.
      // An item still on its way, and the stop itself, may fail; nobody waits for them.
      pending?.catch(() => undefined);
      void Promise.resolve(iterator.return?.()).catch(() => undefined);
    }
  }
}

/**
 * The `error` event of a body: a string as it is, one `data:` line per line of it (so a line break
 * never ends the event early), any other body as JSON.
 */
function errorEventOf(body: unknown): string {
  const text = typeof body === 'string' ? body : JSON.stringify(body ?? null);
  const lines = text.split(/\r\n|\r|\n/).map((line) => `data: ${line.replace(/\0/g, '')}`);
  return `event: error\n${lines.join('\n')}\n\n`;
}

/** The next item, or `undefined` when `ms` passed first; the pending item stays pending. */
async function nextOrTick<T>(
  pending: Promise<IteratorResult<T>>,
  ms: number | undefined,
): Promise<IteratorResult<T> | undefined> {
  if (ms === undefined) {
    return pending;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tick = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      resolve(undefined);
    }, ms);
  });
  try {
    return await Promise.race([pending, tick]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Closes a stream that is not read: its items stop and its chunks close (a file, an upload's temp
 * file). A provider calls it when the answer fails before the stream is handed on, e.g. for a
 * header Node.js refuses to write; otherwise the file stays open.
 */
export function abandonStream(stream: HttpReplyStream): void {
  stream.stop?.();
  // Never awaited: the chunks close in their own time (a file being read).
  void Promise.resolve(stream.chunks[Symbol.asyncIterator]().return?.()).catch(() => undefined);
}

/**
 * Writes a stream to a Node.js writable (a `ServerResponse`) as its items come; a failing NDJSON
 * stream aborts it, and a client that goes away stops the handler's stream (`return()`). A target
 * gone before the first chunk (the client left while the handler ran) is never written: the stream
 * is stopped (`stop`) and its chunks closed, so the handler's items and a file being read are
 * released. A failure of the transport is logged (`debug` for a client gone, `warn` otherwise).
 *
 * The chunks are written by a loop that waits for `'drain'` when the socket is full, not through
 * `Readable.from` and `pipeline`: their streams and end-of-stream listeners held about 10 KiB more
 * per open answer, which counts for a feed with many readers (server-560).
 */
export function pipeStream(stream: HttpReplyStream, target: Writable): void {
  const abandon = (): void => {
    abandonStream(stream);
  };
  if (target.destroyed || target.writableEnded) {
    abandon();
    return;
  }
  // A HEAD request answered by a GET route: the head alone, the stream never read (a file, an
  // export). The route's request names GET, so the method comes from the Node.js request.
  if ((target as { readonly req?: IncomingMessage }).req?.method === 'HEAD') {
    abandon();
    target.end();
    return;
  }
  // A client gone closes the chunks at once, as a pipe did: the loop may wait for an item. The
  // close comes from an event, after `chunks` is set.
  const guarded = guardChunks(stream, target, () => {
    void Promise.resolve(chunks.return?.()).catch(() => undefined);
    inCallOf(stream)(() => {
      log.debug('a stream was not written to its end, its client went away', {
        code: 'ERR_STREAM_PREMATURE_CLOSE',
      });
    });
  });
  const chunks = guarded[Symbol.asyncIterator]();
  void writeChunks(stream, chunks, target);
}

/** Writes the chunks to `target` and ends it; a failing stream aborts it and is logged. */
async function writeChunks(
  stream: HttpReplyStream,
  chunks: AsyncIterator<string | Uint8Array>,
  target: Writable,
): Promise<void> {
  try {
    for (;;) {
      const step = await chunks.next();
      if (step.done === true || target.destroyed) {
        break;
      }
      if (!target.write(step.value)) {
        await roomIn(target);
      }
    }
  } catch (e) {
    if (!target.destroyed) {
      // In the call's context: the loop runs on from the socket's events (server-543).
      logStreamFailure(stream, e);
      // Broken after what was written: Node sends the writes of a tick together on the next one,
      // so the head and the items before the failure go out first (an empty write calls back once
      // they did), then the connection ends without the end of the body.
      target.write('', () => {
        target.destroy();
      });
    }
    return;
  }
  if (!target.destroyed && !target.writableEnded) {
    target.end();
  }
}

/** Waits until `target` takes more bytes (`'drain'`) or closes. */
function roomIn(target: Writable): Promise<void> {
  return new Promise((resolve) => {
    const settle = (): void => {
      target.off('drain', settle);
      target.off('close', settle);
      resolve();
    };
    target.on('drain', settle);
    target.on('close', settle);
  });
}

/**
 * The chunks of a stream, stopped when its client takes no more bytes for `stream.writeStallMs`:
 * the writer (a pipe into `target`) asks for the next chunk only when the socket has room, so the
 * time between handing out a chunk and the next ask is the time the client keeps the socket's
 * buffer full. Past the limit the stream is stopped (`stop`, the producer's `return()`), `target`
 * is destroyed with its socket, and one warning is logged. The time the stream waits for its own
 * next item never counts. With `stream.maxQueuedBytes` (server-sent events) the chunks are read
 * ahead into a queue while the socket is full, and a reader more than that many bytes behind is
 * cut the same way (server-566); without it nothing is read ahead: backpressure holds the
 * producer. Without either limit (`undefined` or `0`) the chunks are given as they are. Whatever the limit, a
 * `target` that closes before the end stops the stream (`stop`) at once. Every provider writes its
 * streams through it (`pipeStream` on `node:http`; Fastify pipes it itself).
 * @param stream - The stream of an answer, its limit set by the provider (`finish`).
 * @param target - The writable the chunks go to: the `ServerResponse` of the request.
 */
export function guardStall(
  stream: HttpReplyStream,
  target: Writable,
): AsyncIterable<string | Uint8Array> {
  return guardChunks(stream, target, undefined);
}

/** `guardStall`, with `onGone` called once when `target` closes before the end. */
function guardChunks(
  stream: HttpReplyStream,
  target: Writable,
  onGone: (() => void) | undefined,
): AsyncIterable<string | Uint8Array> {
  // A client that goes away stops the handler's items at once: the writer notices a closed
  // socket only when it writes, so a stream waiting for its next item (an SSE feed between
  // events) would hold its handler until the next item or keep-alive.
  let isStopped = false;
  const stopOnce = (): void => {
    if (!isStopped) {
      isStopped = true;
      stream.stop?.();
    }
  };
  target.once('close', () => {
    if (!target.writableFinished) {
      try {
        stopOnce();
      } catch (e) {
        log.warn('stopping the stream of a client gone failed', e);
      }
      onGone?.();
    }
  });
  const stallMs = stream.writeStallMs ?? 0;
  const maxQueuedBytes = stream.maxQueuedBytes ?? 0;
  if (stallMs <= 0 && maxQueuedBytes <= 0) {
    return stream.chunks;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const disarm = (): void => {
    clearTimeout(timer);
    timer = undefined;
  };
  // Set below, before any chunk is asked for.
  let source: AsyncIterator<string | Uint8Array> = stream.chunks[Symbol.asyncIterator]();
  /** Stops the stream and destroys its socket, with one warning. */
  const cut = (message: string, fields: Readonly<Record<string, unknown>>): void => {
    disarm();
    if (target.destroyed) {
      return;
    }
    inCallOf(stream)(() => {
      log.warn(message, { ...fields, bufferedBytes: target.writableLength });
    });
    // A `stop` that throws (an own stream, an iterator whose `return()` throws at once) runs in
    // a timer: logged, and the stream ended all the same, never the process.
    try {
      stopOnce();
    } catch (e) {
      log.warn('stopping a stalled stream failed', e);
    }
    // Never awaited: the producer may wait for an item.
    void Promise.resolve(source.return?.()).catch(() => undefined);
    target.destroy();
  };
  const queue = { bytes: 0 };
  if (maxQueuedBytes > 0) {
    source = readAhead(source, maxQueuedBytes, queue, (queuedBytes) => {
      cut('a stream was stopped, its client fell behind', {
        eventStreamMaxQueuedBytes: maxQueuedBytes,
        queuedBytes,
      });
    });
  }
  if (stallMs <= 0) {
    const ahead = source;
    return { [Symbol.asyncIterator]: () => ahead };
  }
  const stall = (): void => {
    timer = undefined;
    cut('a stream was stopped, its client read nothing', {
      [stream.writeStallOption ?? 'streamWriteStallMs']: stallMs,
      ...(maxQueuedBytes > 0 ? { queuedBytes: queue.bytes } : {}),
      ...stallHintOf(stream, maxQueuedBytes),
    });
  };
  const done: IteratorReturnResult<undefined> = { done: true, value: undefined };
  const iterator: AsyncIterableIterator<string | Uint8Array> = {
    next: async () => {
      disarm();
      const step = await source.next();
      if (step.done !== true && !target.destroyed) {
        timer = setTimeout(stall, stallMs);
        timer.unref();
      }
      return step;
    },
    return: async () => {
      disarm();
      await Promise.resolve(source.return?.()).catch(() => undefined);
      return done;
    },
    [Symbol.asyncIterator]: () => iterator,
  };
  return iterator;
}

/**
 * The chunks of `source`, read ahead into a queue while the writer waits for room in its socket,
 * so the items of a producer nobody can pause pile up where they are counted (server-566).
 * Past `maxBytes` queued, `onOverflow` is called once and nothing more is read; the caller cuts
 * the reader there and the queued chunks are dropped with its socket (a reader that far behind
 * connects again with `Last-Event-ID`). An error of the source comes after the chunks before it.
 * `counter.bytes` holds the bytes queued, for the warning of a stalled reader.
 */
function readAhead(
  source: AsyncIterator<string | Uint8Array>,
  maxBytes: number,
  counter: { bytes: number },
  onOverflow: (queuedBytes: number) => void,
): AsyncIterator<string | Uint8Array> {
  const queue: (string | Uint8Array)[] = [];
  let queuedBytes = 0;
  const count = (delta: number): void => {
    queuedBytes += delta;
    counter.bytes = queuedBytes;
  };
  let end: { readonly error?: unknown; readonly isError: boolean } | undefined;
  let isClosed = false;
  let isStarted = false;
  let wake: (() => void) | undefined;
  const notify = (): void => {
    const waiting = wake;
    wake = undefined;
    waiting?.();
  };
  const pump = async (): Promise<void> => {
    try {
      for (;;) {
        const step = await source.next();
        if (isClosed) {
          return;
        }
        if (step.done === true) {
          end = { isError: false };
          break;
        }
        const chunk = step.value;
        queue.push(chunk);
        count(typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.byteLength);
        if (queuedBytes > maxBytes) {
          end = { isError: false };
          isClosed = true;
          onOverflow(queuedBytes);
          break;
        }
        notify();
      }
    } catch (e) {
      end = { error: e, isError: true };
    }
    notify();
  };
  const done: IteratorReturnResult<undefined> = { done: true, value: undefined };
  return {
    next: async () => {
      if (!isStarted) {
        isStarted = true;
        void pump();
      }
      while (queue.length === 0 && end === undefined) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
      const chunk = queue.shift();
      if (chunk !== undefined) {
        count(-(typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.byteLength));
        return { done: false, value: chunk };
      }
      if (end?.isError === true) {
        throw end.error;
      }
      return done;
    },
    return: async () => {
      isClosed = true;
      queue.length = 0;
      end ??= { isError: false };
      notify();
      await Promise.resolve(source.return?.()).catch(() => undefined);
      return done;
    },
  };
}

/**
 * Logs a stream that could not be written to its end, in the context of its call (server-543):
 * `debug` for a client gone, `warn` otherwise. `pipeStream` calls it; a provider whose framework
 * pipes the stream itself (Fastify) calls it on the source's `'error'`.
 */
export function logStreamFailure(stream: HttpReplyStream, error: unknown): void {
  inCallOf(stream)(() => {
    logFailure(error);
  });
}

/** Runs work in the context of the stream's call, or as it is for a stream without one. */
function inCallOf(stream: HttpReplyStream): (work: () => void) => void {
  return (
    stream.runInCall ??
    ((work) => {
      work();
    })
  );
}

/** A stream that could not be written to its end: a client gone is expected, anything else not. */
function logFailure(error: unknown): void {
  const code = (error as { code?: unknown } | undefined)?.code;
  if (code === 'ERR_STREAM_PREMATURE_CLOSE' || code === 'ERR_STREAM_UNABLE_TO_PIPE') {
    log.debug('a stream was not written to its end, its client went away', { code });
  } else {
    log.warn('a stream was not written to its end', error);
  }
}

/**
 * The answer of a `HEAD` request without its stream: the stream is stopped before it is read (a
 * file, an export, the items of a handler) and its media type goes into the headers; any other
 * answer stays as it is. A route's `GET` answer of a `HEAD` request goes through it on the
 * platforms that do not write to a Node.js response (`pipeStream` does the same there).
 * @see RFC 9110 9.3.2
 */
export function withoutStream(reply: HttpReply): HttpReply {
  const { stream, ...rest } = reply;
  if (stream === undefined) {
    return reply;
  }
  abandonStream(stream);
  return { ...rest, headers: { ...reply.headers, 'Content-Type': stream.contentType } };
}

/** Limits of `bufferReply`. */
export interface BufferLimits {
  /**
   * The longest time the stream is read; past it the stream is stopped and the answer is
   * `StreamBufferTimeoutError` (504). Without it, or `0`, the stream is read to its end.
   */
  readonly timeoutMs?: number;
  /**
   * The most bytes the stream may take; past them it is stopped and the answer is
   * `StreamBufferTooLargeError` (507), so a download or an export is never read into memory whole
   * for a caller that refuses it anyway (a bulk entry). Without it the stream takes what it gives.
   * An answer without a stream is left as it is: its body is in memory already.
   */
  readonly maxBytes?: number;
}

/**
 * A stream read to its end as one text answer, for platforms that cannot send an answer in parts
 * (function platforms, `dispatch`); a failing NDJSON stream answers its error instead, one that
 * does not end within `limits.timeoutMs` (an endless event stream) is stopped and answers
 * `StreamBufferTimeoutError`, and one that passes `limits.maxBytes` is stopped and answers
 * `StreamBufferTooLargeError`.
 */
export async function bufferReply(reply: HttpReply, limits: BufferLimits = {}): Promise<HttpReply> {
  if (reply.stream === undefined) {
    return reply;
  }
  const parts: Uint8Array[] = [];
  const timeoutMs = limits.timeoutMs ?? 0;
  const maxBytes = limits.maxBytes ?? Number.POSITIVE_INFINITY;
  let size = 0;
  const iterator = reply.stream.chunks[Symbol.asyncIterator]();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late =
    timeoutMs > 0
      ? new Promise<'late'>((resolve) => {
          timer = setTimeout(() => {
            resolve('late');
          }, timeoutMs);
        })
      : undefined;
  try {
    for (;;) {
      const next = iterator.next();
      const step = late === undefined ? await next : await Promise.race([next, late]);
      if (step === 'late') {
        // The pending read settles when the stream stops; its outcome is not needed.
        next.catch(() => undefined);
        void Promise.resolve(iterator.return?.()).catch(() => undefined);
        return errorReply(new StreamBufferTimeoutError({ timeoutMs }));
      }
      if (step.done === true) {
        break;
      }
      const chunk = step.value;
      const part = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      size += part.byteLength;
      if (size > maxBytes) {
        // Measured while it is read: the parts read so far are dropped, the rest is never read.
        void Promise.resolve(iterator.return?.()).catch(() => undefined);
        return errorReply(new StreamBufferTooLargeError({ maxBytes }));
      }
      parts.push(part);
    }
  } catch (e) {
    return errorReply(e);
  } finally {
    clearTimeout(timer);
  }
  const bytes = Buffer.concat(parts);
  return {
    status: reply.status,
    headers: reply.headers,
    // The bytes of a file stay bytes; the encoded items are text.
    body: reply.stream.format === 'bytes' ? new Uint8Array(bytes) : bytes.toString('utf8'),
    contentType: reply.stream.contentType,
  };
}
