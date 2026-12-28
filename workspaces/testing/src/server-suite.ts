import fs from 'node:fs';
import {
  request as httpRequest,
  ServerResponse,
  type IncomingMessage,
  type Server,
} from 'node:http';
import { connect } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  asl,
  callSignal,
  BaseError,
  CALL_REQUEST,
  ConflictError,
  correlation,
  defineCheck,
  ErrorDef,
  Field,
  ForbiddenError,
  Fqn,
  Input,
  InputFor,
  Output,
  Logger,
  NoInput,
  packageAssets,
  pipeline,
  provider,
  type DurationReport,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  Body,
  BodyLimit,
  contract,
  Cookie,
  Delete,
  EventStream,
  Get,
  Head,
  Header,
  HttpApi,
  HttpList,
  Options,
  PageQuery,
  Patch,
  Path,
  Post,
  Query,
  Status,
  Upload,
  Version,
  type HttpFile,
} from '@leyyo/common-http';
import {
  ClientGoneError,
  Controller,
  Download,
  FileRangeError,
  HTTP_REQUEST,
  HTTP_RESPONSE,
  httpRedirect,
  httpErrorFilters,
  httpCall,
  httpServer,
  httpStatic,
  StreamBody,
  UPLOAD_FILE_PREFIX,
  UploadStorage,
  type HttpServerOptions,
  type UploadedFile,
  type HttpServerProvider,
} from '@leyyo/server';
import type { HandlerContext } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/**
 * The behaviour every HTTP server provider must have, run against a real port with `fetch`:
 * `serverSuite(1, (http) => FastifyProvider.create().http(http).attach())`.
 */

@ErrorDef({ message: 'Order {{orderId}} is locked' })
class OrderLockedError extends ConflictError {}

class OrderDto {
  @Field('leyyo.core.Integer')
  id!: number;
  @Field('leyyo.core.PlainText')
  title!: string;
}

class OrderIdDto {
  @Path()
  @Field('leyyo.core.Integer')
  orderId!: number;
}

class FeedQuery {
  @Path()
  @Field('leyyo.core.Integer')
  orderId!: number;
  @Header('Last-Event-ID')
  @Field('leyyo.core.PlainText | undefined')
  lastEventId?: string;
}

class NewOrderDto {
  @Field('leyyo.core.PlainText')
  title!: string;
  @Header('Accept-Language')
  @Field('leyyo.core.PlainText | undefined')
  language?: string;
}

class AvatarDto {
  @Path()
  @Field('leyyo.core.Integer')
  orderId!: number;
  @Body()
  @Field('leyyo.core.PlainText')
  caption!: string;
  @Upload({ maxSizeBytes: 10, types: ['image/png'] })
  @Field('leyyo.http.HttpFile')
  image!: HttpFile;
}

/** What the avatar route answers: the file's size and text, and the caption. */
class AvatarReplyDto {
  @Field('leyyo.core.Integer')
  size!: number;
  @Field('string')
  caption!: string;
  @Field('string')
  text!: string;
}

/** What the notes route answers. */
class NoteReplyDto {
  @Field('leyyo.core.Integer')
  orderId!: number;
  @Field('string')
  text!: string;
  @Field('string | undefined')
  theme?: string;
}

/** What the scan route answers: the size of the body and whether it came as bytes. */
class ScanReplyDto {
  @Field('number')
  size!: number;
  @Field('boolean')
  isBytes!: boolean;
}

/** A search whose fields are all optional: any object passes, a body that is not one never. */
class SearchDto {
  @Field('leyyo.core.PlainText | undefined')
  text?: string;
}

class NoteDto {
  @Path()
  @Field('leyyo.core.Integer')
  orderId!: number;
  @Field('leyyo.core.PlainText')
  text!: string;
  @Cookie('Theme')
  @Field('leyyo.core.PlainText | undefined')
  theme?: string;
}

@Fqn(FQN)
@HttpApi('/orders')
class SuiteApi {
  @Get('/:orderId')
  @Input(OrderIdDto)
  @Output(OrderDto)
  one(input: OrderIdDto): Promise<OrderDto> {
    return contract(input);
  }

  @Get()
  @Input(PageQuery)
  @Output(HttpList.type(OrderDto))
  list(input: PageQuery): Promise<HttpList<OrderDto>> {
    return contract(input);
  }

  @Post()
  @Input(NewOrderDto)
  @Output(OrderDto)
  create(input: NewOrderDto): Promise<OrderDto> {
    return contract(input);
  }

  @Post()
  @Version(2)
  @Input(NewOrderDto)
  @Output(OrderDto)
  createV2(input: NewOrderDto): Promise<OrderDto> {
    return contract(input);
  }

  @Delete('/:orderId')
  @Input(OrderIdDto)
  remove(input: OrderIdDto): Promise<void> {
    return contract(input);
  }

  @Post('/:orderId/avatar')
  @Input(AvatarDto)
  @Output(AvatarReplyDto)
  @Status(202)
  avatar(input: AvatarDto): Promise<{ size: number; caption: string; text: string }> {
    return contract(input);
  }

  @Get('/:orderId/label')
  @Input(OrderIdDto)
  // Open on purpose: the handler's mistake (an object where text is promised) must reach the writer.
  @Output('unknown')
  label(input: OrderIdDto): Promise<string> {
    return contract(input);
  }

  @Post('/:orderId/notes')
  @Input(NoteDto)
  @Output(NoteReplyDto)
  @Status(200)
  note(input: NoteDto): Promise<{ orderId: number; text: string; theme: string | undefined }> {
    return contract(input);
  }

  @Get('/:orderId/events')
  @Input(OrderIdDto)
  @Output(OrderDto)
  events(input: OrderIdDto): AsyncIterable<OrderDto> {
    return contract(input);
  }

  @Get('/:orderId/feed')
  @EventStream({ id: 'id', event: 'order-changed', retryMs: 3000, keepAliveMs: 20 })
  @Input(FeedQuery)
  @Output(OrderDto)
  feed(input: FeedQuery): AsyncIterable<OrderDto> {
    return contract(input);
  }
}

/** The late stream, apart from `SuiteApi`, which has enough endpoints. */
@HttpApi('/orders')
class SuiteLateApi {
  @Get('/:orderId/late')
  @Input(OrderIdDto)
  @Output(OrderDto)
  late(input: OrderIdDto): Promise<AsyncIterable<OrderDto>> {
    return contract(input);
  }
}

/** A slow answer, for the drain of a server that closes while it is written. */
@HttpApi('/orders')
class SuiteSlowApi {
  @Get('/:orderId/slow')
  @Input(OrderIdDto)
  @Output(OrderDto)
  slow(input: OrderIdDto): Promise<OrderDto> {
    return contract(input);
  }

  // A body read in full before the call: a client that sends it slowly is cut by requestTimeoutMs.
  @Post('/:orderId/slow')
  @Input('unknown')
  @Output(ScanReplyDto)
  @Status(200)
  take(input: unknown): Promise<{ size: number; isBytes: boolean }> {
    return contract(input);
  }
}

/** The raw body, the redirect and the refused header, apart from `SuiteApi` as well. */
@HttpApi('/orders')
class SuiteMoreApi {
  // An input of any type takes the body as it is: a body of an unknown media type as its bytes.
  @Post('/scan')
  @Input('unknown')
  @Output(ScanReplyDto)
  @Status(200)
  scan(input: unknown): Promise<{ size: number; isBytes: boolean }> {
    return contract(input);
  }

  // The peer of the call (`CALL_REQUEST.peer`), whatever the client sends in X-Forwarded-For.
  @Get('/:orderId/peer')
  @Input(OrderIdDto)
  @Output('string')
  peer(input: OrderIdDto): Promise<string> {
    return contract(input);
  }

  // The handler reads the bytes of the body as they came, e.g. to check a webhook signature.
  @Post('/raw')
  @Input('unknown')
  @Output('string')
  @Status(200)
  raw(input: unknown): Promise<string> {
    return contract(input);
  }

  @Post('/search')
  @Input(SearchDto)
  @Output('string')
  @Status(200)
  search(input: SearchDto): Promise<string> {
    return contract(input);
  }

  @Post('/:orderId/pay')
  @Input(OrderIdDto)
  @Output(OrderDto)
  pay(input: OrderIdDto): Promise<OrderDto> {
    return contract(input);
  }

  @Get('/:orderId/tag')
  @Input(OrderIdDto)
  @Output('string')
  tag(input: OrderIdDto): Promise<string> {
    return contract(input);
  }

  @Get('/:orderId/wait')
  @Input(OrderIdDto)
  @Output('string')
  wait(input: OrderIdDto): Promise<string> {
    return contract(input);
  }
}

/**
 * The abort of the waiting route: its reason once the client left, and whether `ctx.signal`
 * followed it (`undefined` with a core whose context has no signal).
 */
const waiting: { reason?: unknown; isContextAborted?: boolean | undefined } = {};

/** Whether the endless stream of the suite was stopped (`return()`) after its client left. */
const endless = { isStopped: false };

/** The flood of the suite (order 98): the items it made, and whether it was stopped. */
const flood = { produced: 0, isStopped: false };

/** The text of one item of the flood, 64 KiB. */
const FLOOD_TEXT = 'f'.repeat(64 * 1024);

/** How many calls of the late stream started. */
const late = { calls: 0 };

@Controller()
class SuiteController extends SuiteApi {
  override one(input: OrderIdDto): Promise<OrderDto> {
    if (input.orderId === 13) {
      return Promise.reject(new OrderLockedError({ orderId: 13 }));
    }
    return Promise.resolve(Object.assign(new OrderDto(), { id: input.orderId, title: 'one' }));
  }

  override list(input: PageQuery): Promise<HttpList<OrderDto>> {
    const items = [1, 2, 3].map((id) => Object.assign(new OrderDto(), { id, title: 't' }));
    return Promise.resolve(
      HttpList.of(items.slice(0, input.limit), { limit: input.limit, offset: 0, total: 3 }),
    );
  }

  override create(input: NewOrderDto, ctx?: HandlerContext): Promise<OrderDto> {
    ctx?.find(HTTP_RESPONSE)?.setHeader('Content-Language', input.language ?? 'en');
    return Promise.resolve(Object.assign(new OrderDto(), { id: 9, title: input.title }));
  }

  override createV2(input: NewOrderDto): Promise<OrderDto> {
    return Promise.resolve(Object.assign(new OrderDto(), { id: 2, title: input.title }));
  }

  override remove(): Promise<void> {
    return Promise.resolve();
  }

  override async avatar(
    input: AvatarDto,
  ): Promise<{ size: number; caption: string; text: string }> {
    const text = new TextDecoder().decode(await input.image.arrayBuffer());
    return { size: input.image.size, caption: input.caption, text };
  }

  override label(input: OrderIdDto, ctx?: HandlerContext): Promise<string> {
    if (input.orderId === 13) {
      // Text is promised but an object comes back: a mistake in the handler.
      ctx?.find(HTTP_RESPONSE)?.setContentType('text/plain; charset=utf-8');
      return Promise.resolve({ id: 13 } as unknown as string);
    }
    ctx?.find(HTTP_RESPONSE)?.setContentType('text/plain; version=0.0.4; charset=utf-8');
    return Promise.resolve(`order_label{id="${String(input.orderId)}"} 1\n`);
  }

  override note(
    input: NoteDto,
    ctx?: HandlerContext,
  ): Promise<{ orderId: number; text: string; theme: string | undefined }> {
    const res = ctx?.find(HTTP_RESPONSE);
    res?.setCookie('seen', String(input.orderId), { httpOnly: true, sameSite: 'lax', path: '/' });
    res?.setCookie('flash', '', { maxAge: 0 });
    return Promise.resolve({ orderId: input.orderId, text: input.text, theme: input.theme });
  }

  /**
   * 13 fails after its first item, 14 asks for SSE itself (before it returns its items: the body
   * of an `async *` method runs only when the stream is read), 99 never ends, 98 never ends and
   * gives large items as fast as it is read (a flood).
   */
  override events(input: OrderIdDto, ctx?: HandlerContext): AsyncIterable<OrderDto> {
    if (input.orderId === 14) {
      ctx?.find(HTTP_RESPONSE)?.setContentType('text/event-stream');
    }
    return this._items(input);
  }

  /**
   * Two events, a pause between them for the keep-alive; after the last id the client saw.
   * @yields {OrderDto} The orders after `Last-Event-ID`.
   */
  override async *feed(input: FeedQuery): AsyncIterable<OrderDto> {
    for (const id of [1, 2].filter((i) => i > Number(input.lastEventId ?? 0))) {
      if (id === 2) {
        await testTool.settle(60);
      }
      yield Object.assign(new OrderDto(), { id, title: `feed ${String(id)}` });
    }
  }

  private async *_items(input: OrderIdDto): AsyncIterable<OrderDto> {
    if (input.orderId === 98) {
      try {
        for (let index = 1; ; index++) {
          flood.produced += 1;
          yield Object.assign(new OrderDto(), { id: index, title: FLOOD_TEXT });
          await Promise.resolve();
        }
      } finally {
        flood.isStopped = true;
      }
    }
    if (input.orderId === 99) {
      try {
        for (let index = 1; ; index++) {
          yield Object.assign(new OrderDto(), { id: index, title: 'endless' });
          await testTool.settle(5);
        }
      } finally {
        endless.isStopped = true;
      }
    }
    for (const id of [1, 2]) {
      await Promise.resolve();
      if (input.orderId === 13 && id === 2) {
        throw new OrderLockedError({ orderId: 13 });
      }
      yield Object.assign(new OrderDto(), { id, title: `event ${String(id)}` });
    }
  }
}

@Controller()
class SuiteLateController extends SuiteLateApi {
  /** A stream answered only after a pause, when its client may have gone already. */
  override async late(input: OrderIdDto): Promise<AsyncIterable<OrderDto>> {
    late.calls++;
    await testTool.settle(80);
    return this._items(input);
  }

  /**
   * One order.
   * @yields {OrderDto} The order of the input.
   */
  private async *_items(input: OrderIdDto): AsyncIterable<OrderDto> {
    await Promise.resolve();
    yield Object.assign(new OrderDto(), { id: input.orderId, title: 'late' });
  }
}

/** How long a slow answer takes (`SuiteSlowController`), changed by each drain test. */
const slow: { delayMs: number; title: string; signals: (AbortSignal | undefined)[] } = {
  delayMs: 0,
  title: 'slow',
  // Of the last slow call: the request's, `ctx.signal` and the one an outgoing call takes.
  signals: [],
};

@Controller()
class SuiteSlowController extends SuiteSlowApi {
  override async slow(input: OrderIdDto, ctx?: HandlerContext): Promise<OrderDto> {
    slow.signals = [ctx?.find(HTTP_REQUEST)?.signal, ctx?.signal, callSignal.signal];
    await testTool.settle(slow.delayMs);
    return Object.assign(new OrderDto(), { id: input.orderId, title: slow.title });
  }

  override take(input: unknown): Promise<{ size: number; isBytes: boolean }> {
    const isBytes = input instanceof Uint8Array;
    return Promise.resolve({ size: isBytes ? input.length : -1, isBytes });
  }
}

@Controller()
class SuiteMoreController extends SuiteMoreApi {
  override scan(input: unknown): Promise<{ size: number; isBytes: boolean }> {
    const isBytes = input instanceof Uint8Array;
    return Promise.resolve({ size: isBytes ? input.length : -1, isBytes });
  }

  /** The peer of the call; `<none>` without one. */
  override peer(_input: OrderIdDto, ctx?: HandlerContext): Promise<string> {
    return Promise.resolve(ctx?.find(CALL_REQUEST)?.peer ?? '<none>');
  }

  /** The body as the client sent it, decoded as UTF-8; `<none>` without raw bytes. */
  override raw(_input: unknown, ctx?: HandlerContext): Promise<string> {
    const raw = ctx?.find(HTTP_REQUEST)?.rawBody;
    return Promise.resolve(raw === undefined ? '<none>' : Buffer.from(raw).toString('utf8'));
  }

  /** The text searched for; `<none>` without one. */
  override search(input: SearchDto): Promise<string> {
    return Promise.resolve(input.text ?? '<none>');
  }

  /** Sends the browser to the order after paying; the order it answers is never sent. */
  override pay(input: OrderIdDto, ctx?: HandlerContext): Promise<OrderDto> {
    if (ctx !== undefined) {
      // 8 goes to an address with characters above U+00FF, which Node.js refuses unencoded.
      httpRedirect.to(
        ctx,
        input.orderId === 8
          ? '/suite/şehir/İstanbul?q=ü&r=%20x#ğ'
          : `/suite/orders/${String(input.orderId)}`,
      );
    }
    return Promise.resolve(Object.assign(new OrderDto(), { id: input.orderId, title: 'paid' }));
  }

  /** Waits until the client leaves (its request's signal aborts), at most 5 s. */
  override wait(_input: OrderIdDto, ctx?: HandlerContext): Promise<string> {
    const signal = ctx?.find(HTTP_REQUEST)?.signal;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        resolve('waited');
      }, 5_000);
      signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        waiting.reason = signal.reason;
        waiting.isContextAborted = (ctx as { signal?: AbortSignal } | undefined)?.signal?.aborted;
        resolve('gone');
      });
    });
  }

  /** A header Node refuses to write: a line break (1) or a character above U+00FF (2). */
  override tag(input: OrderIdDto, ctx?: HandlerContext): Promise<string> {
    ctx
      ?.find(HTTP_RESPONSE)
      ?.setHeader('Order-Tag', input.orderId === 1 ? 'a\r\nInjected: 1' : 'ğ');
    return Promise.resolve('tag');
  }
}

class PartDto {
  @Path()
  @Field('leyyo.core.PlainText')
  partId!: string;
}

class PartViewDto {
  @Path()
  @Field('leyyo.core.PlainText')
  partId!: string;
  @Path()
  @Field('leyyo.core.PlainText')
  view!: string;
}

/**
 * The routes of a part of the Velo supplier with a `:partId`, mounted before the fixed ones of
 * `SuiteFixedPartController`: the fixed part must still win (todo [21]).
 */
@Controller({ path: '/parts' })
class SuiteParamPartController {
  @Get('/:partId')
  @Input(PartDto)
  @Output('string')
  one(input: PartDto): string {
    return `part ${input.partId}`;
  }

  @Get('/:partId/stock')
  @Input(PartDto)
  @Output('string')
  stock(input: PartDto): string {
    return `stock of ${input.partId}`;
  }

  @Get('/:partId/:view')
  @Input(PartViewDto)
  @Output('string')
  view(input: PartViewDto): string {
    return `${input.view} of ${input.partId}`;
  }
}

class ShelfDto {
  @Path()
  @Field('leyyo.core.PlainText')
  shelfId!: string;
}

class ShelfNameDto {
  @Path()
  @Field('leyyo.core.PlainText')
  name!: string;
}

class ShelfFileDto {
  @Path()
  @Field('leyyo.core.PlainText')
  shelfId!: string;
  @Path()
  @Field('leyyo.core.PlainText')
  path!: string;
}

class ShelfRestDto {
  @Path()
  @Field('leyyo.core.PlainText')
  rest!: string;
}

/**
 * The shelves of the Velo warehouse: a parameter with a pattern beside one without on the same
 * place, and wildcards for the rest of a path, mounted least specific first (server-41).
 */
@Controller({ path: '/shelves' })
class SuiteShelfController {
  @Get('/*rest')
  @Input(ShelfRestDto)
  @Output('string')
  rest(input: ShelfRestDto): string {
    return `rest ${input.rest}`;
  }

  @Get('/:name')
  @Input(ShelfNameDto)
  @Output('string')
  named(input: ShelfNameDto): string {
    return `shelf named ${input.name}`;
  }

  @Get('/:shelfId(\\d+)')
  @Input(ShelfDto)
  @Output('string')
  one(input: ShelfDto): string {
    return `shelf ${input.shelfId}`;
  }

  @Get('/:shelfId(\\d+)/files/*path')
  @Input(ShelfFileDto)
  @Output('string')
  file(input: ShelfFileDto): string {
    return `file ${input.path} of ${input.shelfId}`;
  }
}

/** Paths of the shelves and their answers: the pattern, the wildcards and what they leave. */
const SHELF_TABLE: readonly (readonly [path: string, answer: string])[] = [
  ['/shelves/12', 'shelf 12'],
  ['/shelves/12/', 'shelf 12'],
  ['/shelves/top', 'shelf named top'],
  ['/shelves/12a', 'shelf named 12a'],
  ['/shelves/12/files/manual.pdf', 'file manual.pdf of 12'],
  ['/shelves/12/files/2026/photo%20one.jpg', 'file 2026/photo one.jpg of 12'],
  ['/shelves/12/files/2026/', 'file 2026 of 12'],
  ['/shelves/top/files/manual.pdf', 'rest top/files/manual.pdf'],
  ['/shelves/12/files', 'rest 12/files'],
  ['/shelves/12/notes/a', 'rest 12/notes/a'],
];

/** The bytes of the large download: 4 MiB, each byte its offset modulo 251. */
const BIG_FILE = Buffer.from(Array.from({ length: 4 * 1024 * 1024 }, (_v, i) => i % 251));

/** The size of each chunk of the large download: 64 KiB. */
const BIG_CHUNK_BYTES = 64 * 1024;

/** The small file of the range route, and its entity tag. */
const SMALL_FILE = '0123456789';
const SMALL_ETAG = '"small-1"';

/** Whether the endless download was stopped after its client left, and whether HEAD read one. */
const downloads = {
  isEndlessStopped: false,
  isSignalAborted: false,
  headReads: 0,
  isNamedClosed: false,
};

/** The conditions of the range route. */
class RangeQuery {
  @Header('Range')
  @Field('leyyo.core.PlainText | undefined')
  range?: string;
  @Header('If-None-Match')
  @Field('leyyo.core.PlainText | undefined')
  ifNoneMatch?: string;
}

/** Downloads streamed as they are read: a large file, a range, an endless one, a HEAD. */
@Controller({ path: '/downloads' })
class SuiteDownloadController {
  // The headers are set before the chunks are returned: the body of an `async *` method runs
  // only when its first chunk is read, after the head of the answer was written.
  @Get('/big')
  @NoInput()
  @Download({ fileName: 'big.bin' })
  big(_input: undefined, ctx?: HandlerContext): AsyncIterable<Uint8Array> {
    const res = ctx?.find(HTTP_RESPONSE);
    res?.setHeader('Content-Length', String(BIG_FILE.length));
    res?.setHeader('ETag', '"big-1"');
    return this._chunks();
  }

  /**
   * The large file in chunks of 64 KiB.
   * @yields {Uint8Array} Each chunk.
   */
  private async *_chunks(): AsyncGenerator<Uint8Array> {
    for (let start = 0; start < BIG_FILE.length; start += BIG_CHUNK_BYTES) {
      await Promise.resolve();
      yield BIG_FILE.subarray(start, start + BIG_CHUNK_BYTES);
    }
  }

  /** 304 for the client's version, 206 for one range, 416 for a range outside the file. */
  @Get('/small')
  @Input(RangeQuery)
  @Download({ fileName: 'small.txt', contentType: 'text/plain; charset=utf-8' })
  small(input: RangeQuery, ctx?: HandlerContext): Readable | undefined {
    const res = ctx?.find(HTTP_RESPONSE);
    res?.setHeader('ETag', SMALL_ETAG);
    res?.setHeader('Accept-Ranges', 'bytes');
    if (input.ifNoneMatch === SMALL_ETAG) {
      res?.setStatus(304);
      return undefined;
    }
    const match = /^bytes=(\d+)-(\d+)$/.exec(input.range ?? '');
    if (match === null) {
      res?.setHeader('Content-Length', String(SMALL_FILE.length));
      return Readable.from([Buffer.from(SMALL_FILE)]);
    }
    const start = Number(match[1]);
    const end = Number(match[2]);
    if (end >= SMALL_FILE.length || start > end) {
      throw new FileRangeError({ range: input.range ?? '', sizeBytes: SMALL_FILE.length });
    }
    res?.setStatus(206);
    res?.setHeader('Content-Range', `bytes ${String(start)}-${String(end)}/10`);
    res?.setHeader('Content-Length', String(end - start + 1));
    return Readable.from([Buffer.from(SMALL_FILE.slice(start, end + 1))]);
  }

  /**
   * Never ends; notes its stop and whether the call's signal aborted.
   * @yields {Uint8Array} A chunk of 1 KiB every 5 ms.
   */
  @Get('/endless')
  @NoInput()
  @Download({ fileName: 'endless.bin' })
  async *endless(_input: undefined, ctx?: HandlerContext): AsyncGenerator<Uint8Array> {
    downloads.isEndlessStopped = false;
    downloads.isSignalAborted = false;
    ctx?.signal.addEventListener('abort', () => {
      downloads.isSignalAborted = true;
    });
    try {
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        yield Buffer.alloc(1024, 1);
      }
    } finally {
      downloads.isEndlessStopped = true;
    }
  }

  /** A stream beside a header no server can write, as a file name set by hand. */
  @Get('/named')
  @NoInput()
  @Download({ fileName: 'named.bin' })
  named(_input: undefined, ctx?: HandlerContext): AsyncIterable<Uint8Array> {
    downloads.isNamedClosed = false;
    ctx?.find(HTTP_RESPONSE)?.setHeader('File-Name', 'satış-ığşİ.csv');
    // Aborted when the stream is closed before its end, so the handler can close its file.
    ctx?.signal.addEventListener('abort', () => {
      downloads.isNamedClosed = true;
    });
    return this._chunks();
  }

  /** Counts the reads of its bytes; a HEAD must read none. */
  @Get('/head')
  @NoInput()
  @Download({ fileName: 'head.bin' })
  head(_input: undefined, ctx?: HandlerContext): AsyncIterable<Uint8Array> {
    ctx?.find(HTTP_RESPONSE)?.setHeader('Content-Length', '3');
    return this._counted();
  }

  /**
   * The three bytes of the HEAD route, counted when read.
   * @yields {Uint8Array} The bytes.
   */
  private async *_counted(): AsyncGenerator<Uint8Array> {
    await Promise.resolve();
    downloads.headReads++;
    yield new Uint8Array([1, 2, 3]);
  }

  /**
   * Its own NDJSON media type: the items are still encoded as JSON lines.
   * @yields {OrderDto} One order.
   */
  @Get('/:orderId/lines')
  @Input(OrderIdDto)
  @Output(OrderDto)
  async *lines(_input: OrderIdDto, ctx?: HandlerContext): AsyncGenerator<OrderDto> {
    ctx?.find(HTTP_RESPONSE)?.setContentType('application/x-ndjson');
    await Promise.resolve();
    yield Object.assign(new OrderDto(), { id: 1, title: 'line' });
  }

  /**
   * No media type of its own: the items are NDJSON, or SSE when the client asks for it.
   * @yields {OrderDto} The order after the input's.
   */
  @Get('/:orderId/events')
  @Input(OrderIdDto)
  @Output(OrderDto)
  async *events(input: OrderIdDto): AsyncGenerator<OrderDto> {
    await Promise.resolve();
    yield Object.assign(new OrderDto(), { id: input.orderId + 1, title: 'event' });
  }
}

/** The fixed routes of the parts, mounted after the routes with a `:partId`. */
@Controller({ path: '/parts' })
class SuiteFixedPartController {
  @Get('/all')
  @Output('string')
  all(): string {
    return 'all parts';
  }

  @Get('/all/stock')
  @Output('string')
  allStock(): string {
    return 'stock of all parts';
  }
}

/** A form with one file, and where the handler keeps it (`moveTo`), if anywhere. */
class StoredFileDto {
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  keepAs?: string;
  @Upload()
  @Field('leyyo.http.HttpFile')
  file!: HttpFile;
}

/** A form with a small file and a large one. */
class SpilledFilesDto {
  @Upload()
  @Field('leyyo.http.HttpFile')
  small!: HttpFile;
  @Upload()
  @Field('leyyo.http.HttpFile')
  large!: HttpFile;
}

/** A form with one file of at most 16 bytes. */
class LimitedFileDto {
  @Upload({ maxSizeBytes: 16 })
  @Field('leyyo.http.HttpFile')
  file!: HttpFile;
}

/** A form whose field takes at most two files. */
class CountedFilesDto {
  @Upload({ maxCount: 2 })
  @Field('unknown')
  files!: unknown;
}

/** A form whose field takes a list of files, up to the form's limit. */
class ManyFilesDto {
  @Upload()
  @Field('leyyo.http.HttpFile[]')
  files!: HttpFile[];
}

/** What a file of an upload route looks like to its handler. */
async function seenFile(file: UploadedFile): Promise<Record<string, unknown>> {
  let streamed = '';
  for await (const chunk of file.stream()) {
    streamed += new TextDecoder().decode(chunk);
  }
  return {
    path: file.path,
    mode: file.path === undefined ? undefined : fs.statSync(file.path).mode & 0o777,
    text: new TextDecoder().decode(await file.arrayBuffer()),
    streamed,
    size: file.size,
  };
}

/** Upload routes whose files go to temp files (server-375). */
@Controller({ path: '/uploads' })
@UploadStorage('temp')
class SuiteUploadController {
  @Post('/temp')
  @Input(StoredFileDto)
  @Output('unknown')
  async temp(input: StoredFileDto): Promise<Record<string, unknown>> {
    const file = input.file as UploadedFile;
    const seen = await seenFile(file);
    if (input.keepAs !== undefined) {
      await file.moveTo(input.keepAs);
    }
    return { ...seen, kept: file.path };
  }

  @Post('/memory')
  @UploadStorage('memory')
  @Input(StoredFileDto)
  @Output('unknown')
  async memory(input: StoredFileDto): Promise<Record<string, unknown>> {
    const file = input.file as UploadedFile;
    const seen = await seenFile(file);
    if (input.keepAs !== undefined) {
      await file.moveTo(input.keepAs);
    }
    return { ...seen, kept: file.path };
  }

  @Post('/limited')
  @Input(LimitedFileDto)
  @Output('unknown')
  limited(input: LimitedFileDto): Record<string, unknown> {
    return { size: input.file.size };
  }

  @Post('/many')
  @Input(ManyFilesDto)
  @Output('unknown')
  many(input: ManyFilesDto): Record<string, unknown> {
    return { count: input.files.length };
  }

  @Post('/counted')
  @Input(CountedFilesDto)
  @Output('unknown')
  counted(input: CountedFilesDto): Record<string, unknown> {
    return { count: Array.isArray(input.files) ? input.files.length : 1 };
  }

  @Post('/spill')
  @UploadStorage({ spillBytes: 8 })
  @Input(SpilledFilesDto)
  @Output('unknown')
  spill(input: SpilledFilesDto): Record<string, unknown> {
    return {
      small: (input.small as UploadedFile).path ?? null,
      large: (input.large as UploadedFile).path ?? null,
    };
  }
}

/**
 * Which handler answers a path, the same on every provider (todo [21]): a fixed part wins over a
 * `:param` at the same place, compared from the left, whichever was mounted first; a trailing `/`
 * is ignored.
 */
class TusOffsetDto {
  @Path()
  @Field('leyyo.core.PlainText')
  uploadId!: string;
}

class TusGetDto {
  @Path()
  @Field('leyyo.core.PlainText')
  id!: string;
}

/**
 * Routes with a body limit of their own, a streamed body, a HEAD and an OPTIONS route, as a tus
 * server has them (server-395). The HEAD and GET routes of `/:id` name their parameter otherwise,
 * so a provider that serves both through one route of its framework hands each its own name.
 */
@Controller({ path: '/tus' })
class SuiteTusController {
  // Answers OPTIONS itself, instead of the server's 204 with Allow.
  @Options()
  @NoInput()
  @Output('undefined')
  discover(_input: undefined, ctx?: HandlerContext): undefined {
    const res = ctx?.find(HTTP_RESPONSE);
    res?.setHeader('Tus-Version', '1.0.0');
    res?.setHeader('Tus-Max-Size', '300');
    return undefined;
  }

  // Wins over the GET route of the path; its answer goes without its body.
  @Head('/:uploadId')
  @Input(TusOffsetDto)
  @Output('string')
  @Status(200)
  offset(input: TusOffsetDto, ctx?: HandlerContext): string {
    ctx?.find(HTTP_RESPONSE)?.setHeader('Upload-Offset', `${input.uploadId}-7`);
    return 'never sent';
  }

  @Get('/:id')
  @Input(TusGetDto)
  @Output('string')
  one(input: TusGetDto): string {
    return `get ${input.id}`;
  }

  // Above the server's bodyLimitBytes (200), read as it comes.
  @Patch('/:id')
  @StreamBody()
  @BodyLimit(300)
  @NoInput()
  @Output('leyyo.core.Integer')
  @Status(200)
  async append(_input: undefined, ctx?: HandlerContext): Promise<number> {
    const stream = ctx?.find(HTTP_REQUEST)?.bodyStream;
    if (stream === undefined) {
      return -1;
    }
    let bytes = 0;
    for await (const piece of stream) {
      bytes += piece.byteLength;
    }
    return bytes;
  }

  // Below the server's bodyLimitBytes.
  @Post('/small')
  @BodyLimit(10)
  @Input('unknown')
  @Output('leyyo.core.Integer')
  @Status(200)
  small(input: unknown): number {
    return JSON.stringify(input).length;
  }

  // Above the server's bodyLimitBytes, for JSON and for the fields of a form alike.
  @Post('/large')
  @BodyLimit(1000)
  @Input('unknown')
  @Output('leyyo.core.Integer')
  @Status(200)
  large(input: unknown): number {
    return JSON.stringify(input).length;
  }
}

/** A merge patch of a record (RFC 7396): its id from the path, the fields from the body. */
class RecordMergeDto {
  @Path()
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText | undefined')
  name?: string;
}

@Fqn(FQN)
class SuiteOperationDto {
  @Field('leyyo.core.PlainText')
  op!: string;
  @Field('leyyo.core.PlainText')
  path!: string;
}

/** A JSON Patch of a record (RFC 6902): the operations are the whole body. */
class RecordJsonPatchDto {
  @Path()
  @Field('leyyo.core.PlainText')
  id!: string;
  @Query()
  @Field('leyyo.core.Integer | undefined')
  revision?: number;
  @Header('If-Match')
  @Field('leyyo.core.PlainText | undefined')
  ifMatch?: string;
  @Body({ whole: true })
  @Field('leyyo.server.testing.SuiteOperationDto[]')
  operations!: SuiteOperationDto[];
}

/** An input-stage check of the record route: no operation on the root of the record. */
const notRootDef = defineCheck({
  fqn: FQN.of('NotRoot'),
  contexts: ['http'],
  stage: 'input',
  failure: ForbiddenError,
});
const NotRoot = notRootDef.factory(() => notRootDef.decorate());
notRootDef.setCallback((ctx) => {
  const input = ctx.input;
  const operations =
    input instanceof RecordJsonPatchDto
      ? input.operations
      : Array.isArray(input)
        ? (input as SuiteOperationDto[])
        : [];
  return operations.every((o) => o.path !== '/');
});

/**
 * A route that takes a second and a third input type by the media type of its body
 * (`@InputFor`, common-1987): a JSON Patch with its id, revision and `If-Match`, and a bare array
 * of operations; every other body is a merge patch.
 */
@Controller({ path: '/records' })
class SuiteRecordController {
  @Patch('/:id')
  @Input(RecordMergeDto)
  @InputFor('application/json-patch+json', RecordJsonPatchDto)
  @InputFor('application/x-operations+json', 'leyyo.server.testing.SuiteOperationDto[]')
  @NotRoot()
  @Output('unknown')
  @Status(200)
  patch(
    input: RecordMergeDto | RecordJsonPatchDto | SuiteOperationDto[],
    ctx?: HandlerContext,
  ): unknown {
    const mediaType = ctx?.inputMediaType ?? null;
    if (input instanceof RecordJsonPatchDto) {
      return {
        mediaType,
        kind: 'json-patch',
        id: input.id,
        revision: input.revision ?? null,
        ifMatch: input.ifMatch ?? null,
        operations: input.operations.map((o) => [
          o instanceof SuiteOperationDto,
          `${o.op} ${o.path}`,
        ]),
      };
    }
    if (Array.isArray(input)) {
      return { mediaType, kind: 'operations', operations: input.map((o) => `${o.op} ${o.path}`) };
    }
    return { mediaType, kind: 'merge', id: input.id, name: input.name ?? null };
  }
}

const ROUTE_TABLE: readonly (readonly [path: string, answer: string])[] = [
  ['/parts/all', 'all parts'],
  ['/parts/all/', 'all parts'],
  ['/parts/brake-pad-7', 'part brake-pad-7'],
  ['/parts/brake-pad-7/', 'part brake-pad-7'],
  ['/parts/all/stock', 'stock of all parts'],
  ['/parts/brake-pad-7/stock', 'stock of brake-pad-7'],
  ['/parts/all/photos', 'photos of all'],
  ['/parts/brake-pad-7/photos', 'photos of brake-pad-7'],
];

const APP = 'https://app.test';

/**
 * Sends a request to a provider without a network (a function platform): it builds the
 * platform's event from the web `Request` and turns the platform's result into a `Response`.
 */
export type SuiteSender = (server: HttpServerProvider, request: Request) => Promise<Response>;

/** What a platform does on its own, before Leyyo sees the request. */
export interface SuiteOptions {
  /**
   * The platform decodes the path itself and answers one that is not valid percent-encoding with
   * its own 400 (Cloud Run functions); the status is still checked, the rest is not.
   */
  readonly isPathRefusedByPlatform?: boolean;
  /**
   * The provider writes the answer's headers to a Node.js response itself although it runs
   * through `send` (Cloud Run functions on the Functions Framework), so a header Node refuses
   * fails there too.
   */
  readonly isHeaderWrittenByProvider?: boolean;
  /** The `node:http` server of a provider on a port, once it listens; for its timeouts. */
  readonly nodeServer?: (server: HttpServerProvider) => Server | undefined;
  /**
   * The peer (`HttpRequest.peer`) every request of the suite comes from: the client's socket,
   * `127.0.0.1`, by default; on a function platform the address its front end gives (`send`).
   */
  readonly peer?: string;
  /**
   * The provider sends a streamed answer as it comes, though it runs through `send` (a fetch
   * platform: the body stream of a `Response`), so the stream tests run as on a server: a
   * failing NDJSON stream breaks the answer, and a client that cancels the body stops the stream.
   */
  readonly isStreamed?: boolean;
}

/**
 * Runs the shared tests: over the network with `fetch`, or through `send` for providers without a
 * port. `_file`, the number of the test file, is kept for the callers.
 */
export function serverSuite(
  _file: number,
  attach: (http: HttpServerOptions) => HttpServerProvider,
  send?: SuiteSender,
  options: SuiteOptions = {},
): void {
  /**
   * An answer of fetch with its body read at once, so its connection goes back to the client's
   * pool: a body never read keeps the connection of undici (Node's fetch) busy, and a later call
   * of the test may wait for it until the test times out. Streams (event-stream, ndjson) and HEAD
   * answers stay as they are; their tests read them.
   */
  const read = async (res: Response): Promise<Response> => {
    const type = res.headers.get('content-type') ?? '';
    if (res.body === null || /event-stream|ndjson/.test(type)) {
      return res;
    }
    const bytes = await res.arrayBuffer();
    return new Response(bytes.byteLength === 0 ? null : bytes, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  };
  let origin = '';
  let server: HttpServerProvider;
  let assets = '';
  /** The folder of the temp files of the uploads, inside `assets`. */
  let uploads = '';
  /** The temp files of uploads left in `uploads`. */
  const leftUploads = (): string[] =>
    fs.existsSync(uploads)
      ? fs.readdirSync(uploads).filter((n) => n.startsWith(UPLOAD_FILE_PREFIX))
      : [];
  /** Posts a form with the given files (field, text) and fields. */
  const postForm = (
    path: string,
    files: readonly (readonly [string, string])[],
    fields: Readonly<Record<string, string>> = {},
  ): Promise<Response> => {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) {
      form.append(name, value);
    }
    for (const [name, text] of files) {
      form.append(name, new Blob([text], { type: 'text/plain' }), `${name}.txt`);
    }
    return call(path, { method: 'POST', body: form });
  };
  const call = async (path: string, init?: RequestInit): Promise<Response> =>
    send === undefined
      ? read(await fetch(`${origin}/suite${path}`, init))
      : send(server, new Request(`http://function.test/suite${path}`, init));

  /**
   * Reads the first chunk of a streamed answer, then leaves: aborts the request over the network,
   * cancels the body of a `Response` through `send`.
   */
  const leave = async (path: string): Promise<void> => {
    const abort = new AbortController();
    const res =
      send === undefined
        ? await fetch(`${origin}/suite${path}`, { signal: abort.signal })
        : await send(server, new Request(`http://function.test/suite${path}`));
    const reader = res.body?.getReader();
    assert.equal((await reader?.read())?.done, false);
    if (send === undefined) {
      abort.abort();
    } else {
      await reader?.cancel();
    }
  };

  beforeAll(async () => {
    // The static files of the suite: an application folder of assets with a public folder.
    assets = fs.mkdtempSync(path.join(os.tmpdir(), 'leyyo-suite-'));
    const files: Readonly<Record<string, string>> = {
      'public/app.css': 'body{color:red}',
      'public/app.3f2a9c.js': 'run();',
      'public/docs/guide.txt': '0123456789',
      'public/.env': 'hidden',
      'public/sub/inner.txt': 'inner',
      'secret.txt': 'outside',
    };
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(assets, file)), { recursive: true });
      fs.writeFileSync(path.join(assets, file), text);
    }
    // A file that is found but cannot be read.
    fs.writeFileSync(path.join(assets, 'public/locked.txt'), 'locked');
    fs.chmodSync(path.join(assets, 'public/locked.txt'), 0o000);
    uploads = path.join(assets, 'uploads');
    packageAssets.useAppDir(assets);
    httpStatic.serve('/static');
    server = attach({
      port: 0,
      host: '127.0.0.1',
      contextPath: 'suite',
      bodyLimitBytes: 200,
      uploadLimitBytes: 4096,
      precognition: true,
      requestTimeoutMs: 120_000,
      cors: { origins: [APP], credentials: true, maxAgeSeconds: 600 },
      securityHeaders: true,
      drainTimeoutMs: 300,
      streamWriteStallMs: 1_000,
      uploadTempDir: uploads,
    });
    httpServer.mount({
      controllers: [
        SuiteParamPartController,
        SuiteShelfController,
        SuiteController,
        SuiteLateController,
        SuiteMoreController,
        SuiteFixedPartController,
        SuiteUploadController,
        SuiteDownloadController,
        SuiteTusController,
        SuiteRecordController,
      ],
    });
    const address = await server.listen();
    origin = `http://127.0.0.1:${String(address.port)}`;
  });

  afterAll(async () => {
    await httpServer.close();
    httpServer.$testReset();
    httpStatic.$testReset();
    packageAssets.$testReset();
    provider.$testClear('http-server');
    if (assets !== '') {
      fs.rmSync(assets, { recursive: true, force: true });
    }
  });

  // Runs before [x.1], whose last tests close the server.
  describe(`route matching`, () => {
    test(`[server-t83] the most specific route answers, whatever the order the routes were mounted in`, async () => {
      for (const [path, answer] of ROUTE_TABLE) {
        const res = await call(path);
        assert.equal(res.status, 200, path);
        assert.equal(await res.json(), answer, path);
      }
    });
  });

  describe(`parameters with a pattern and wildcards (server-41)`, () => {
    test(`[server-t654] a pattern picks its values and leaves the rest to the next route; a wildcard takes the rest of the path, decoded`, async () => {
      for (const [path, answer] of SHELF_TABLE) {
        const res = await call(path);
        assert.equal(res.status, 200, path);
        assert.equal(await res.json(), answer, path);
      }
    });

    test(`[server-t655] HEAD and a method without a route answer as on any other path`, async () => {
      const head = await call('/shelves/12/files/manual.pdf', { method: 'HEAD' });
      assert.equal(head.status, 200);
      assert.equal(await head.text(), '');
      const refused = await call('/shelves/12/files/manual.pdf', { method: 'DELETE' });
      assert.equal(refused.status, 405);
      assert.match(refused.headers.get('allow') ?? '', /GET/);
    });
  });

  describe(`body limits, streamed bodies, HEAD and OPTIONS routes (server-395)`, () => {
    test(`[server-t627] @BodyLimit replaces bodyLimitBytes for its route, smaller or larger, JSON and forms alike`, async () => {
      const json = (path: string, body: string): Promise<Response> =>
        call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
      const small = await json('/tus/small', '"abc"');
      assert.equal(small.status, 200);
      assert.equal(await small.json(), 5);
      const refused = await json('/tus/small', JSON.stringify('x'.repeat(20)));
      assert.equal(refused.status, 413);
      testMatch.like(await refused.json(), { name: 'leyyo.http.BodyTooLargeError' });
      // Larger than the server's 200 bytes.
      const text = 'y'.repeat(500);
      const large = await json('/tus/large', JSON.stringify(text));
      assert.equal(large.status, 200);
      assert.equal(await large.json(), 502);
      const form = new FormData();
      form.append('note', 'z'.repeat(600));
      const posted = await call('/tus/large', { method: 'POST', body: form });
      assert.equal(posted.status, 200);
      const tooLarge = await json('/tus/large', JSON.stringify('w'.repeat(1200)));
      assert.equal(tooLarge.status, 413);
      testMatch.like(await tooLarge.json(), { name: 'leyyo.http.BodyTooLargeError' });
    });

    test(`[server-t628] a streamed body (@StreamBody) reaches its route within the route's own limit`, async () => {
      const patch = (bytes: number): Promise<Response> =>
        call('/tus/a', {
          method: 'PATCH',
          headers: { 'content-type': 'application/offset+octet-stream' },
          body: new Uint8Array(bytes),
        });
      // Larger than the server's 200 bytes, within the route's 300.
      const taken = await patch(250);
      assert.equal(taken.status, 200);
      assert.equal(await taken.json(), 250);
      const refused = await patch(400);
      assert.equal(refused.status, 413);
      testMatch.like(await refused.json(), { name: 'leyyo.http.BodyTooLargeError' });
    });

    test(`[server-t629] a HEAD route (@Head) wins over the GET route of its path and answers without a body`, async () => {
      const head = await call('/tus/abc', { method: 'HEAD' });
      assert.equal(head.status, 200);
      assert.equal(head.headers.get('upload-offset'), 'abc-7');
      assert.equal(await head.text(), '');
      const get = await call('/tus/abc');
      assert.equal(get.status, 200);
      assert.equal(await get.json(), 'get abc');
      assert.equal(get.headers.get('upload-offset'), null);
    });

    test(`[server-t630] an OPTIONS route (@Options) answers OPTIONS itself; a CORS preflight is still the server's`, async () => {
      const options = await call('/tus', { method: 'OPTIONS' });
      assert.equal(options.status, 204);
      assert.equal(options.headers.get('tus-version'), '1.0.0');
      assert.equal(options.headers.get('allow'), null);
      const preflight = await call('/tus', {
        method: 'OPTIONS',
        headers: { origin: APP, 'access-control-request-method': 'POST' },
      });
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get('access-control-allow-origin'), APP);
      assert.equal(preflight.headers.get('tus-version'), null);
      // A path without an OPTIONS route keeps the 204 with Allow.
      const other = await call('/tus/abc', { method: 'OPTIONS' });
      assert.equal(other.status, 204);
      assert.equal(other.headers.get('allow'), 'GET, HEAD, PATCH, OPTIONS');
    });
  });

  describe(`input types by the media type of the body (common-1987)`, () => {
    const patch = (body: unknown, type: string, query = '', headers: Record<string, string> = {}) =>
      call(`/records/r7${query}`, {
        method: 'PATCH',
        headers: { 'content-type': type, ...headers },
        body: JSON.stringify(body),
      });

    test(`[server-t636] a body in the media type of @InputFor is read and checked with its type, its other fields from their sources; any other body with the main type`, async () => {
      const operations = [
        { op: 'replace', path: '/name' },
        { op: 'remove', path: '/note' },
      ];
      const jsonPatch = await patch(
        operations,
        'Application/JSON-Patch+JSON; charset=utf-8',
        '?revision=3',
        { 'if-match': '"v3"' },
      );
      assert.equal(jsonPatch.status, 200);
      assert.deepEqual(await jsonPatch.json(), {
        mediaType: 'application/json-patch+json',
        kind: 'json-patch',
        id: 'r7',
        revision: 3,
        ifMatch: '"v3"',
        operations: [
          [true, 'replace /name'],
          [true, 'remove /note'],
        ],
      });
      // A bare array as the whole input.
      const bare = await patch(operations, 'application/x-operations+json');
      assert.equal(bare.status, 200);
      assert.deepEqual(await bare.json(), {
        mediaType: 'application/x-operations+json',
        kind: 'operations',
        operations: ['replace /name', 'remove /note'],
      });
      // Every other media type takes the main type, with the media type the call named.
      for (const type of ['application/merge-patch+json', 'application/json']) {
        const merge = await patch({ name: 'Ann' }, type);
        assert.equal(merge.status, 200, type);
        assert.deepEqual(
          await merge.json(),
          { mediaType: type, kind: 'merge', id: 'r7', name: 'Ann' },
          type,
        );
      }
    });

    test(`[server-t637] each type refuses what it does not take with a 422 at its path; the input-stage check runs on every type`, async () => {
      const wrongItem = await patch([{ op: 'add' }], 'application/json-patch+json');
      assert.equal(wrongItem.status, 422);
      const items = ((await wrongItem.json()) as { items: { params: { path: string } }[] }).items;
      assert.equal(items[0]?.params.path, '$.operations[0].path');
      const bareItem = await patch([{ path: '/a' }], 'application/x-operations+json');
      assert.equal(bareItem.status, 422);
      testMatch.like(await bareItem.json(), { items: [{ params: { path: '$[0].op' } }] });
      // The array in the main type's media type meets an object type: one 422 at $.
      const asMerge = await patch([{ op: 'add', path: '/a' }], 'application/merge-patch+json');
      assert.equal(asMerge.status, 422);
      testMatch.like(await asMerge.json(), { items: [{ params: { path: '$' } }] });
      // The input-stage check of the route sees the checked operations of both types.
      for (const type of ['application/json-patch+json', 'application/x-operations+json']) {
        const root = await patch([{ op: 'remove', path: '/' }], type);
        assert.equal(root.status, 403, type);
      }
    });
  });

  describe(`HTTP server provider`, () => {
    test(`[server-t84] reads path and query; a list is the items and pagination envelope`, async () => {
      const one = await call('/orders/7');
      assert.equal(one.status, 200);
      assert.ok(one.headers.get('content-type')?.includes('application/json'));
      testMatch.same(await one.json(), { id: 7, title: 'one' });
      const list = await call('/orders?limit=2');
      testMatch.same(await list.json(), {
        items: [
          { id: 1, title: 't' },
          { id: 2, title: 't' },
        ],
        pagination: { limit: 2, offset: 0, total: 3 },
      });
      assert.equal(list.headers.get('total-count'), null);
      assert.equal(list.headers.get('result-offset'), null);
    });

    test(`[server-t530] a JSON answer is written to the socket as bytes, never as text`, async () => {
      // Node holds a text answer that the client does not read three times (the text, the text
      // joined to the head, its bytes in the socket), bytes once (slow-client finding, 2026-12-10).
      const end = vi.spyOn(ServerResponse.prototype, 'end');
      onTestFinished(() => {
        end.mockRestore();
      });
      const one = await call('/orders/7');
      assert.equal(one.status, 200);
      const bodies = end.mock.calls
        .map((c) => c[0] as unknown)
        .filter((c) => c !== undefined && typeof c !== 'function');
      // A provider that does not write through node:http (a function platform) writes nothing here.
      for (const body of bodies) {
        assert.ok(body instanceof Uint8Array, `written as ${typeof body}`);
      }
    });

    test(`[server-t85] reads a JSON body and headers; statuses and response headers follow the handler`, async () => {
      const created = await call('/orders', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'accept-language': 'tr',
          'correlation-id': 'suite-1',
        },
        body: JSON.stringify({ title: 'new' }),
      });
      assert.equal(created.status, 201);
      assert.equal(created.headers.get('content-language'), 'tr');
      assert.equal(created.headers.get('correlation-id'), 'suite-1');
      testMatch.same(await created.json(), { id: 9, title: 'new' });
      const removed = await call('/orders/7', { method: 'DELETE' });
      assert.equal(removed.status, 204);
      assert.equal(await removed.text(), '');
    });

    test(`[server-t86] errors share one body: handler errors, unknown routes, bad and large bodies`, async () => {
      const locked = await call('/orders/13');
      assert.equal(locked.status, 409);
      const lockedBody = (await locked.json()) as Record<string, unknown>;
      testMatch.like(lockedBody, { name: 'OrderLockedError' });
      // The standard body: the time next to the error; the services it went through only for a
      // caller inside the platform (PROPAGATION_TRUSTED_KINDS), never for this outside caller.
      assert.equal(typeof lockedBody['time'], 'number');
      assert.equal('services' in lockedBody, false);
      const missing = await call('/nothing');
      assert.equal(missing.status, 404);
      testMatch.like(await missing.json(), {
        name: 'leyyo.http.RouteNotFoundError',
      });
      // A server on a port writes the name as the status text (HTTP/1.1); a platform cannot.
      if (send === undefined) {
        assert.equal(locked.statusText, 'OrderLockedError');
        assert.equal(missing.statusText, 'leyyo.http.RouteNotFoundError');
      }
      const post = (body: string) =>
        call('/orders', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
        });
      const broken = await post('{"title":');
      assert.equal(broken.status, 400);
      testMatch.like(await broken.json(), { name: 'leyyo.http.InvalidBodyError' });
      const large = await post(JSON.stringify({ title: 'x'.repeat(500) }));
      assert.equal(large.status, 413);
      testMatch.like(await large.json(), {
        name: 'leyyo.http.BodyTooLargeError',
      });
    });

    test(`[server-t603] a gzip, deflate or br body is decompressed, within the body limit`, async () => {
      const post = (body: Uint8Array, encoding: string) =>
        call('/orders', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'content-encoding': encoding },
          body: Buffer.from(body),
        });
      const json = JSON.stringify({ title: 'packed' });
      for (const [encoding, pack] of [
        ['gzip', gzipSync],
        ['deflate', deflateSync],
        ['br', brotliCompressSync],
      ] as const) {
        const created = await post(pack(json), encoding);
        assert.equal(created.status, 201, encoding);
        testMatch.like(await created.json(), { title: 'packed' });
      }
      // The limit counts the decompressed bytes: 60 bytes on the wire, 100 000 unpacked.
      const bomb = gzipSync(JSON.stringify({ title: 'x'.repeat(100_000) }));
      assert.ok(bomb.length < 200);
      const large = await post(bomb, 'gzip');
      assert.equal(large.status, 413);
      testMatch.like(await large.json(), { name: 'leyyo.http.BodyTooLargeError' });
    });

    test(`[server-t604] a body that is not what its Content-Encoding says is 400`, async () => {
      const post = (body: Uint8Array) =>
        call('/orders', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
          body: Buffer.from(body),
        });
      const cut = gzipSync(JSON.stringify({ title: 'packed' })).subarray(0, 8);
      for (const body of [Buffer.from('{"title":"plain"}'), cut]) {
        const broken = await post(body);
        assert.equal(broken.status, 400);
        testMatch.like(await broken.json(), { name: 'leyyo.http.InvalidBodyError' });
      }
    });

    test(`[server-t605] Precognition: true only checks the input: 204 or the validation errors, never the handler`, async () => {
      const check = (body: unknown, only?: string) =>
        call('/orders', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            precognition: 'true',
            ...(only === undefined ? {} : { 'precognition-validate-only': only }),
          },
          body: JSON.stringify(body),
        });
      const fine = await check({ title: 'new' });
      assert.equal(fine.status, 204);
      assert.equal(fine.headers.get('precognition'), 'true');
      assert.equal(fine.headers.get('precognition-success'), 'true');
      assert.ok((fine.headers.get('vary') ?? '').includes('Precognition'));
      assert.equal(await fine.text(), '');
      const invalid = await check({});
      assert.equal(invalid.status, 422);
      assert.equal(invalid.headers.get('precognition'), 'true');
      assert.equal(invalid.headers.get('precognition-success'), null);
      const errors = (await invalid.json()) as { items: { params: { path: string } }[] };
      testMatch.same(
        errors.items.map((i) => i.params.path),
        ['$.title'],
      );
      // Only the fields asked about: the missing title is not this field's error.
      assert.equal((await check({}, 'note')).status, 204);
      assert.equal((await check({}, 'note, title')).status, 422);
    });

    test(`[server-t376] an error filter that changes the status changes the status of the body too`, async () => {
      httpErrorFilters.add(({ error, standard }) =>
        error instanceof OrderLockedError ? { ...standard, status: 423 } : undefined,
      );
      onTestFinished(() => {
        httpErrorFilters.$testReset();
      });
      const locked = await call('/orders/13');
      assert.equal(locked.status, 423);
      testMatch.like(await locked.json(), { name: 'OrderLockedError', status: 423 });
      // An error the filter leaves to the standard answer keeps its own status in both.
      const missing = await call('/nothing');
      assert.equal(missing.status, 404);
      testMatch.like(await missing.json(), { status: 404 });
    });

    test(`[server-t367] a JSON body that is not an object fails a DTO route with one 422 at $`, async () => {
      const post = (path: string, body: string) =>
        call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
      // All-optional (`/orders/search`) and required fields (`/orders`): never read as `{}`.
      for (const path of ['/orders/search', '/orders']) {
        for (const body of ['null', '[]', '"x"', '42', 'true']) {
          const res = await post(path, body);
          assert.equal(res.status, 422, `${path} ${body}`);
          const answer = (await res.json()) as { name: string; items: unknown[] };
          assert.equal(answer.name, 'leyyo.core.ValidationError', `${path} ${body}`);
          assert.equal(answer.items.length, 1, `${path} ${body}`);
          testMatch.like(
            answer.items[0],
            { name: 'leyyo.core.TypeMismatchError', params: { path: '$' } },
            `${path} ${body}`,
          );
        }
      }
      // A text body is not an object either.
      const text = await call('/orders/search', {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: 'x',
      });
      assert.equal(text.status, 422);
    });

    test(`[server-t368] no body or an empty one is an empty object to a DTO route whose fields are all optional`, async () => {
      const none = await call('/orders/search', { method: 'POST' });
      assert.equal(none.status, 200);
      assert.equal(await none.json(), '<none>');
      const empty = await call('/orders/search', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '',
      });
      assert.equal(empty.status, 200);
      assert.equal(await empty.json(), '<none>');
      const given = await call('/orders/search', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"text":"bike"}',
      });
      assert.equal(given.status, 200);
      assert.equal(await given.json(), 'bike');
      // Required fields still fail one by one without a body.
      const required = await call('/orders', { method: 'POST' });
      assert.equal(required.status, 422);
    });

    test(`[server-t87] takes multipart uploads with their form fields; limits are checked`, async () => {
      const send = (content: string, type: string) => {
        const form = new FormData();
        form.append('caption', 'front');
        form.append('image', new Blob([content], { type }), 'a.png');
        return call('/orders/1/avatar', { method: 'POST', body: form });
      };
      const ok = await send('png!', 'image/png');
      assert.equal(ok.status, 202);
      testMatch.same(await ok.json(), { size: 4, caption: 'front', text: 'png!' });
      assert.equal((await send('x'.repeat(40), 'image/png')).status, 413);
      assert.equal((await send('txt', 'text/plain')).status, 422);
    });

    test(`[server-t379] uploads kept in temp files: mode 0600 and a random name in the folder, the same HttpFile shape, removed when the call ends`, async () => {
      const res = await postForm('/uploads/temp', [['file', 'on disk']]);
      assert.equal(res.status, 201);
      const seen = (await res.json()) as Record<string, unknown>;
      const kept = String(seen['path']);
      assert.equal(path.dirname(kept), uploads);
      assert.ok(path.basename(kept).startsWith(`${UPLOAD_FILE_PREFIX}${String(process.pid)}-`));
      assert.ok(!kept.includes('file.txt'), 'never the name the client sent');
      testMatch.like(seen, { mode: 0o600, text: 'on disk', streamed: 'on disk', size: 7 });
      await vi.waitFor(() => {
        assert.equal(fs.existsSync(kept), false);
      });
    });

    test(`[server-t380] moveTo keeps a temp file after the call, by a rename`, async () => {
      const keepAs = path.join(assets, 'kept.txt');
      onTestFinished(() => {
        fs.rmSync(keepAs, { force: true });
      });
      const res = await postForm('/uploads/temp', [['file', 'keep me']], { keepAs });
      assert.equal(res.status, 201);
      const seen = (await res.json()) as Record<string, unknown>;
      assert.equal(seen['kept'], keepAs);
      assert.equal(fs.readFileSync(keepAs, 'utf8'), 'keep me');
      assert.equal(fs.existsSync(String(seen['path'])), false);
      await vi.waitFor(() => {
        testMatch.same(leftUploads(), []);
      });
    });

    test(`[server-t565] a file in memory is read whole and moveTo writes its bytes as they came (mode 0600)`, async () => {
      const keepAs = path.join(assets, 'kept-memory.txt');
      onTestFinished(() => {
        fs.rmSync(keepAs, { force: true });
      });
      const text = Array.from({ length: 400 }, (_, i) => `line ${String(i)};`).join('');
      const res = await postForm('/uploads/memory', [['file', text]], { keepAs });
      assert.equal(res.status, 201);
      const seen = (await res.json()) as Record<string, unknown>;
      testMatch.like(seen, { text, streamed: text, size: text.length, kept: keepAs });
      assert.equal(seen['path'], undefined);
      assert.equal(fs.readFileSync(keepAs, 'utf8'), text);
      assert.equal(fs.statSync(keepAs).mode & 0o777, 0o600);
    });

    test(`[server-t381] a spill threshold keeps a small file in memory and puts a larger one in a temp file`, async () => {
      const res = await postForm('/uploads/spill', [
        ['small', 'tiny'],
        ['large', 'larger than eight bytes'],
      ]);
      assert.equal(res.status, 201);
      const seen = (await res.json()) as { small: string | null; large: string | null };
      assert.equal(seen.small, null);
      assert.equal(path.dirname(seen.large ?? ''), uploads);
      await vi.waitFor(() => {
        testMatch.same(leftUploads(), []);
      });
    });

    test(`[server-t772] a second file in a field of one file stops the read with 413 and leaves no temp file`, async () => {
      // nvl-1052: as Multer's maxCount of 1; the DTO refused it with 422 after it was read whole.
      const res = await postForm('/uploads/temp', [
        ['file', 'first'],
        ['file', 'second'],
      ]);
      assert.equal(res.status, 413);
      testMatch.like(await res.json(), {
        name: 'leyyo.http.UploadCountError',
        params: { field: 'file', maxCount: 1 },
      });
      await vi.waitFor(() => {
        testMatch.same(leftUploads(), []);
      });
    });

    test(`[server-t382] a form refused past uploadLimitBytes leaves no temp file`, async () => {
      const res = await postForm('/uploads/spill', [
        ['small', 'x'.repeat(3000)],
        ['large', 'y'.repeat(3000)],
      ]);
      assert.equal(res.status, 413);
      await vi.waitFor(() => {
        testMatch.same(leftUploads(), []);
      });
    });

    test(`[server-t496] a file past the maxSizeBytes of its field is refused as it is read, with the field's limit, and leaves no temp file`, async () => {
      const fits = await postForm('/uploads/limited', [['file', '0123456789abcdef']]);
      assert.equal(fits.status, 201);
      testMatch.same(await fits.json(), { size: 16 });
      // Larger than uploadLimitBytes too: the field's limit stops the read first.
      const large = await postForm('/uploads/limited', [['file', 'x'.repeat(5000)]]);
      assert.equal(large.status, 413);
      testMatch.like(await large.json(), {
        name: 'leyyo.http.UploadTooLargeError',
        params: { field: 'file', maxSizeBytes: 16 },
      });
      await vi.waitFor(() => {
        testMatch.same(leftUploads(), []);
      });
    });

    test(`[server-t599] a field with more files than its maxCount is refused with 413 as the files come (server-500)`, async () => {
      const fits = await postForm('/uploads/counted', [
        ['files', 'one'],
        ['files', 'two'],
      ]);
      assert.equal(fits.status, 201);
      testMatch.same(await fits.json(), { count: 2 });
      const many = await postForm('/uploads/counted', [
        ['files', 'one'],
        ['files', 'two'],
        ['files', 'three'],
      ]);
      assert.equal(many.status, 413);
      testMatch.like(await many.json(), {
        name: 'leyyo.http.UploadCountError',
        params: { field: 'files', maxCount: 2 },
      });
      await vi.waitFor(() => {
        testMatch.same(leftUploads(), []);
      });
    });

    test(`[server-t497] a file in a field the route does not declare is refused with 400 and never stored`, async () => {
      const res = await postForm('/uploads/temp', [
        ['file', 'kept'],
        ['other', 'never stored'],
      ]);
      assert.equal(res.status, 400);
      testMatch.like(await res.json(), {
        name: 'leyyo.http.UnexpectedUploadError',
        params: { field: 'other' },
      });
      await vi.waitFor(() => {
        testMatch.same(leftUploads(), []);
      });
      assert.equal((await postForm('/uploads/temp', [['file', 'kept']])).status, 201);
    });

    test(`[server-t88] answers text as it is when the handler sets its media type`, async () => {
      const text = await call('/orders/7/label');
      assert.equal(text.status, 200);
      assert.ok(text.headers.get('content-type')?.includes('text/plain'));
      assert.ok(text.headers.get('content-type')?.includes('version=0.0.4'));
      assert.equal(await text.text(), 'order_label{id="7"} 1\n');
      const wrong = await call('/orders/13/label');
      assert.equal(wrong.status, 500);
      assert.ok(wrong.headers.get('content-type')?.includes('application/json'));
    });

    test(`[server-t89] reads and writes the correlation id under the configured header; off writes none`, async () => {
      try {
        correlation.configure({ header: 'Request-Id' });
        const renamed = await call('/orders/2', { headers: { 'request-id': 'suite-2' } });
        assert.equal(renamed.headers.get('request-id'), 'suite-2');
        assert.equal(renamed.headers.get('correlation-id'), null);
        correlation.configure({ isEnabled: false });
        const off = await call('/orders/2', { headers: { 'request-id': 'suite-3' } });
        assert.equal(off.status, 200);
        assert.equal(off.headers.get('request-id'), null);
        assert.equal(off.headers.get('correlation-id'), null);
      } finally {
        correlation.$testReset();
      }
    });

    test(`[server-t406] answers a 404 in a call of its own: the correlation id in the header and the body`, async () => {
      const ids = ['suite-404-a', 'suite-404-b'];
      for (const id of ids) {
        const missing = await call('/nothing', { headers: { 'correlation-id': id } });
        assert.equal(missing.status, 404);
        assert.equal(missing.headers.get('correlation-id'), id);
        testMatch.like(await missing.json(), {
          name: 'leyyo.http.RouteNotFoundError',
          correlation: id,
        });
      }
      // Without one, the call's own id (made, or the platform's request id), the same in both.
      const unnamed = await call('/nothing');
      const made = unnamed.headers.get('correlation-id');
      assert.equal(typeof made, 'string');
      testMatch.like(await unnamed.json(), { correlation: made });
      // A path with routes of other methods (405) is answered in its own call too.
      const refused = await call('/orders/2', {
        method: 'PUT',
        headers: { 'correlation-id': 'suite-405' },
      });
      assert.equal(refused.status, 405);
      assert.equal(refused.headers.get('correlation-id'), 'suite-405');
    });

    test(`[server-t600] answers a preflight, an unreadable body and an unreadable path in a call of their own (server-410)`, async () => {
      const preflight = await call('/orders/2', {
        method: 'OPTIONS',
        headers: {
          origin: APP,
          'access-control-request-method': 'DELETE',
          'correlation-id': 'suite-preflight',
        },
      });
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get('correlation-id'), 'suite-preflight');
      const broken = await call('/orders', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'correlation-id': 'suite-body' },
        body: '{"title":',
      });
      assert.equal(broken.status, 400);
      assert.equal(broken.headers.get('correlation-id'), 'suite-body');
      testMatch.like(await broken.json(), {
        name: 'leyyo.http.InvalidBodyError',
        correlation: 'suite-body',
      });
      if (options.isPathRefusedByPlatform === true) {
        return;
      }
      const path = await call('/orders/%E0%A4%A', { headers: { 'correlation-id': 'suite-path' } });
      assert.equal(path.status, 400);
      assert.equal(path.headers.get('correlation-id'), 'suite-path');
      testMatch.like(await path.json(), {
        name: 'leyyo.http.InvalidPathError',
        correlation: 'suite-path',
      });
    });

    test(`[server-t407] replaces a malformed or too long correlation id on a 404, as on a route`, async () => {
      for (const given of ['bad id!', 'x'.repeat(129)]) {
        const missing = await call('/nothing', { headers: { 'correlation-id': given } });
        assert.equal(missing.status, 404);
        const made = missing.headers.get('correlation-id');
        assert.ok(made !== null && made !== given && /^[\w.:-]{1,128}$/.test(made));
        testMatch.like(await missing.json(), { correlation: made });
        const routed = await call('/orders/2', { headers: { 'correlation-id': given } });
        assert.equal(routed.status, 200);
        assert.notEqual(routed.headers.get('correlation-id'), given);
      }
    });

    test(`[server-t90] reads url-encoded bodies and cookies; sets cookies, one header each`, async () => {
      const noted = await call('/orders/4/notes', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          cookie: 'Theme=dark; other=1',
        },
        body: 'text=hello+world%21',
      });
      assert.equal(noted.status, 200);
      testMatch.same(await noted.json(), { orderId: 4, text: 'hello world!', theme: 'dark' });
      const cookies = noted.headers.getSetCookie();
      assert.equal(cookies.length, 2);
      assert.match(cookies[0] ?? '', /^seen=4; Path=\/; HttpOnly; SameSite=Lax$/);
      assert.match(cookies[1] ?? '', /^flash=; Max-Age=0$/);
      const large = await call('/orders/4/notes', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: `text=${'x'.repeat(300)}`,
      });
      assert.equal(large.status, 413);
    });

    test(`[server-t91] answers CORS preflights and writes CORS and security headers on every answer`, async () => {
      const preflight = await call('/orders/2', {
        method: 'OPTIONS',
        headers: {
          origin: APP,
          'access-control-request-method': 'DELETE',
          'access-control-request-headers': 'authorization',
        },
      });
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get('access-control-allow-origin'), APP);
      assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');
      assert.ok(preflight.headers.get('access-control-allow-methods')?.includes('DELETE'));
      assert.equal(preflight.headers.get('access-control-allow-headers'), 'authorization');
      assert.equal(preflight.headers.get('access-control-max-age'), '600');
      const refused = await call('/orders/2', {
        method: 'OPTIONS',
        headers: { origin: 'https://evil.test', 'access-control-request-method': 'GET' },
      });
      assert.equal(refused.status, 204);
      assert.equal(refused.headers.get('access-control-allow-origin'), null);
      const one = await call('/orders/2', { headers: { origin: APP } });
      assert.equal(one.status, 200);
      assert.equal(one.headers.get('access-control-allow-origin'), APP);
      assert.equal(one.headers.get('access-control-expose-headers'), 'Correlation-Id');
      assert.equal(one.headers.get('x-content-type-options'), 'nosniff');
      assert.ok(one.headers.get('strict-transport-security')?.includes('max-age='));
      const missing = await call('/nothing', { headers: { origin: APP } });
      assert.equal(missing.status, 404);
      assert.equal(missing.headers.get('access-control-allow-origin'), APP);
      assert.equal(missing.headers.get('x-frame-options'), 'SAMEORIGIN');
    });

    test(`[server-t92] streams the items of an async iterable as NDJSON or as server-sent events`, async () => {
      const ndjson = await call('/orders/7/events');
      assert.equal(ndjson.status, 200);
      assert.ok(ndjson.headers.get('content-type')?.includes('application/x-ndjson'));
      assert.equal(await ndjson.text(), '{"id":1,"title":"event 1"}\n{"id":2,"title":"event 2"}\n');
      const sse = await call('/orders/7/events', { headers: { accept: 'text/event-stream' } });
      assert.ok(sse.headers.get('content-type')?.includes('text/event-stream'));
      assert.equal(sse.headers.get('cache-control'), 'no-cache');
      assert.equal(
        await sse.text(),
        // The comment first: the head of the answer goes out at once (nvl-1060).
        ': open\n\ndata: {"id":1,"title":"event 1"}\n\ndata: {"id":2,"title":"event 2"}\n\n',
      );
      const own = await call('/orders/14/events');
      assert.ok(own.headers.get('content-type')?.includes('text/event-stream'));
    });

    test(`[server-t93] an event stream route answers SSE with ids, its event name, retry and keep-alives`, async () => {
      const feed = await call('/orders/7/feed');
      assert.ok(feed.headers.get('content-type')?.includes('text/event-stream'));
      const text = await feed.text();
      assert.equal(text.startsWith('retry: 3000\n\n'), true);
      assert.ok(text.includes('id: 1\nevent: order-changed\ndata: {"id":1,"title":"feed 1"}\n\n'));
      assert.ok(text.includes(': keep-alive\n\n'));
      assert.equal(
        text.endsWith('id: 2\nevent: order-changed\ndata: {"id":2,"title":"feed 2"}\n\n'),
        true,
      );
      const again = await call('/orders/7/feed', { headers: { 'last-event-id': '1' } });
      const rest = await again.text();
      assert.ok(!rest.includes('"id":1'));
      assert.ok(rest.includes('id: 2\n'));
    });

    test(`[server-t94] a failing stream ends with an error event (SSE) or a broken answer (NDJSON)`, async () => {
      const sse = await call('/orders/13/events', { headers: { accept: 'text/event-stream' } });
      const text = await sse.text();
      assert.ok(text.includes('data: {"id":1,"title":"event 1"}\n\n'));
      assert.match(text, /event: error\ndata: \{"name":"OrderLockedError"/);
      if (send !== undefined && options.isStreamed !== true) {
        // A platform that buffers the answer sends the error instead.
        const ndjson = await call('/orders/13/events');
        assert.equal(ndjson.status, 409);
        return;
      }
      const ndjson = await call('/orders/13/events');
      assert.equal(ndjson.status, 200);
      await assert.rejects(ndjson.text());
    });

    test(`[server-t549] a stream that fails while written is logged with the context of its request`, async () => {
      if (send !== undefined) {
        return;
      }
      const seen: (string | undefined)[] = [];
      const proto = Logger.prototype as unknown as { readonly warn: unknown };
      const logged = vi.spyOn(proto, 'warn', 'get').mockReturnValue((...args: unknown[]) => {
        if (args[0] === 'a stream was not written to its end') {
          seen.push(asl.correlationId);
        }
      });
      onTestFinished(() => {
        logged.mockRestore();
      });
      const ndjson = await call('/orders/13/events', {
        headers: { 'correlation-id': 'suite-t549' },
      });
      await assert.rejects(ndjson.text());
      await vi.waitFor(() => {
        assert.equal(seen.length, 1);
      });
      testMatch.same(seen, ['suite-t549']);
    });

    test(`[server-t555] a stream answer adds no listener past Node's limit (no MaxListenersExceededWarning)`, async () => {
      if (send !== undefined) {
        return;
      }
      const warnings: string[] = [];
      const onWarning = (warning: Error): void => {
        warnings.push(warning.name);
      };
      process.on('warning', onWarning);
      onTestFinished(() => {
        process.off('warning', onWarning);
      });
      const sse = await call('/orders/1/events', { headers: { accept: 'text/event-stream' } });
      await sse.text();
      // Node emits the warning on the next tick.
      await testTool.settle(20);
      testMatch.same(
        warnings.filter((w) => w === 'MaxListenersExceededWarning'),
        [],
      );
    });

    test(`[server-t95] stops the handler's stream when the client goes away`, async () => {
      if (send !== undefined && options.isStreamed !== true) {
        // Buffering platforms read every item; an endless stream has no place there.
        return;
      }
      await leave('/orders/99/events');
      await vi.waitFor(
        () => {
          assert.equal(endless.isStopped, true);
        },
        { timeout: 1000, interval: 10 },
      );
    });

    test(`[server-t397] streams the bytes of a download as they are read, with the handler's headers`, async () => {
      const res = await call('/downloads/big');
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), 'application/octet-stream');
      assert.equal(res.headers.get('content-length'), String(BIG_FILE.length));
      assert.equal(res.headers.get('etag'), '"big-1"');
      assert.equal(res.headers.get('content-disposition'), 'attachment; filename=big.bin');
      const bytes = Buffer.from(await res.arrayBuffer());
      assert.equal(bytes.length, BIG_FILE.length);
      assert.equal(bytes.equals(BIG_FILE), true);
    });

    test(`[server-t398] a streamed download answers a range with 206 and Content-Range, from a Node.js Readable`, async () => {
      const whole = await call('/downloads/small');
      assert.equal(whole.status, 200);
      assert.equal(await whole.text(), SMALL_FILE);
      const part = await call('/downloads/small', { headers: { range: 'bytes=2-5' } });
      assert.equal(part.status, 206);
      assert.equal(part.headers.get('content-range'), 'bytes 2-5/10');
      assert.equal(part.headers.get('content-length'), '4');
      assert.ok(part.headers.get('content-type')?.startsWith('text/plain'));
      assert.equal(await part.text(), '2345');
    });

    test(`[server-t399] a download answers 304 by its status and no body, 416 by a thrown error`, async () => {
      const fresh = await call('/downloads/small', { headers: { 'if-none-match': SMALL_ETAG } });
      assert.equal(fresh.status, 304);
      assert.equal(fresh.headers.get('etag'), SMALL_ETAG);
      assert.equal(await fresh.text(), '');
      const outside = await call('/downloads/small', { headers: { range: 'bytes=4-40' } });
      assert.equal(outside.status, 416);
      assert.ok(outside.headers.get('content-type')?.includes('application/json'));
      testMatch.like(await outside.json(), { name: 'leyyo.http.FileRangeError' });
    });

    test(`[server-t400] a client that leaves a download stops its generator and aborts the call's signal`, async () => {
      if (send !== undefined && options.isStreamed !== true) {
        // Buffering platforms read every chunk; an endless download has no place there.
        return;
      }
      await leave('/downloads/endless');
      await vi.waitFor(
        () => {
          assert.equal(downloads.isEndlessStopped, true);
          assert.equal(downloads.isSignalAborted, true);
        },
        { timeout: 2000, interval: 10 },
      );
    });

    test(`[server-t740] a stream whose headers cannot be written is closed, not left open`, async () => {
      if (send !== undefined && options.isStreamed !== true) {
        // Buffering platforms read the stream before they see the headers.
        return;
      }
      const res = await call('/downloads/named');
      assert.equal(res.status, 500);
      testMatch.like(await res.json(), { name: 'leyyo.core.InternalError' });
      await vi.waitFor(
        () => {
          assert.equal(downloads.isNamedClosed, true);
        },
        { timeout: 1000, interval: 10 },
      );
    });

    test(`[server-t401] item streams stay as they were: an own NDJSON type, NDJSON by default, SSE on Accept`, async () => {
      const own = await call('/downloads/1/lines');
      assert.ok(own.headers.get('content-type')?.includes('application/x-ndjson'));
      assert.equal(await own.text(), '{"id":1,"title":"line"}\n');
      const ndjson = await call('/downloads/1/events');
      assert.ok(ndjson.headers.get('content-type')?.includes('application/x-ndjson'));
      assert.equal(await ndjson.text(), '{"id":2,"title":"event"}\n');
      const sse = await call('/downloads/1/events', { headers: { accept: 'text/event-stream' } });
      assert.ok(sse.headers.get('content-type')?.includes('text/event-stream'));
      assert.equal(await sse.text(), ': open\n\ndata: {"id":2,"title":"event"}\n\n');
    });

    test(`[server-t402] HEAD of a streamed download answers its headers and never reads its bytes`, async () => {
      const reads = downloads.headReads;
      const res = await call('/downloads/head', { method: 'HEAD' });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-length'), '3');
      assert.equal(res.headers.get('content-type'), 'application/octet-stream');
      assert.equal(await res.text(), '');
      assert.equal(downloads.headReads, reads);
    });

    test(`[server-t96] hands upgrades on by path when it can; other paths get 404`, async () => {
      const upgrade = {
        path: '/suite/echo',
        handle: (_request: unknown, socket: { end(text: string): void }) => {
          socket.end(
            'HTTP/1.1 101 Switching Protocols\r\nUpgrade: echo\r\nConnection: Upgrade\r\n\r\n',
          );
        },
      };
      if (!server.canUpgrade) {
        assert.throws(
          () => {
            server.addUpgrade(upgrade);
          },
          testMatch.error({ code: 'leyyo.http.upgrade-unsupported' }),
        );
        return;
      }
      server.addUpgrade(upgrade);
      assert.throws(
        () => {
          server.addUpgrade(upgrade);
        },
        testMatch.error({ code: 'leyyo.http.duplicate-upgrade' }),
      );
      assert.match(await upgradeTo(origin, '/suite/echo'), /^HTTP\/1\.1 101 /);
      assert.match(await upgradeTo(origin, '/suite/other'), /^HTTP\/1\.1 404 /);
    });

    test('[server-t507] disposing an upgrade releases its path without removing a later registration', async () => {
      if (!server.canUpgrade) {
        return;
      }
      const upgrade = {
        path: '/suite/released-upgrade',
        handle: (_request: unknown, socket: { end(text: string): void }) => {
          socket.end(
            'HTTP/1.1 101 Switching Protocols\r\nUpgrade: echo\r\nConnection: Upgrade\r\n\r\n',
          );
        },
      };
      const first = server.addUpgrade(upgrade);
      let second: (() => void) | undefined;
      try {
        assert.match(await upgradeTo(origin, upgrade.path), /^HTTP\/1\.1 101 /);
        first();
        assert.match(await upgradeTo(origin, upgrade.path), /^HTTP\/1\.1 404 /);
        second = server.addUpgrade(upgrade);
        first();
        assert.match(await upgradeTo(origin, upgrade.path), /^HTTP\/1\.1 101 /);
      } finally {
        first();
        second?.();
      }
    });

    test(`[server-t97] an upgrade handler that throws fails that upgrade with 500, never the process`, async () => {
      if (!server.canUpgrade) {
        return;
      }
      server.addUpgrade({
        path: '/suite/broken',
        handle: () => {
          throw new BaseError('a broken upgrade');
        },
      });
      assert.match(await upgradeTo(origin, '/suite/broken'), /^HTTP\/1\.1 500 /);
      assert.match(await upgradeTo(origin, '/suite/other'), /^HTTP\/1\.1 404 /);
    });

    test('[server-t663] hands on the raw requests of a path prefix when it can, before any routing', async () => {
      const raw = {
        path: '/suite/raw-echo/',
        handle: async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
          const chunks: Buffer[] = [];
          for await (const chunk of request) {
            chunks.push(chunk as Buffer);
          }
          response.writeHead(200, {
            'Content-Type': 'text/plain',
            'Raw-Method': request.method ?? '',
          });
          response.end(`${request.url ?? ''}|${Buffer.concat(chunks).toString('utf8')}`);
        },
      };
      if (!server.canServeRaw) {
        assert.throws(
          () => {
            server.addRawPath(raw);
          },
          testMatch.error({ code: 'leyyo.http.raw-path-unsupported' }),
        );
        return;
      }
      const remove = server.addRawPath(raw);
      onTestFinished(remove);
      assert.throws(
        () => {
          server.addRawPath({ ...raw, path: '/suite/raw-echo' });
        },
        testMatch.error({ code: 'leyyo.http.duplicate-raw-path' }),
      );
      // The prefix itself, with and without the slash, and what is below it; the query as it came.
      for (const target of ['/raw-echo', '/raw-echo/', '/raw-echo/a/b?EIO=4&t=x%20y']) {
        const got = await call(target);
        assert.equal(got.status, 200);
        assert.equal(got.headers.get('raw-method'), 'GET');
        assert.equal(await got.text(), `/suite${target}|`);
      }
      // The body is the handler's to read: no parser of the server touched it.
      const posted = await call('/raw-echo/', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{ not json',
      });
      assert.equal(posted.status, 200);
      assert.equal(await posted.text(), '/suite/raw-echo/|{ not json');
      // A path that only starts with the same letters is the server's.
      assert.equal((await call('/raw-echoes')).status, 404);
      assert.equal((await call('/orders/7')).status, 200);
    });

    test('[server-t664] a raw path takes its prefix from the routes, the longest prefix wins, and a disposer gives it back', async () => {
      if (!server.canServeRaw) {
        return;
      }
      const answer =
        (text: string) =>
        (_request: IncomingMessage, response: ServerResponse): void => {
          response.end(text);
        };
      const outer = server.addRawPath({ path: '/suite/orders', handle: answer('outer') });
      const inner = server.addRawPath({ path: '/suite/orders/7', handle: answer('inner') });
      onTestFinished(() => {
        outer();
        inner();
      });
      assert.equal(await (await call('/orders/7')).text(), 'inner');
      assert.equal(await (await call('/orders/7/lines')).text(), 'inner');
      assert.equal(await (await call('/orders/8')).text(), 'outer');
      inner();
      assert.equal(await (await call('/orders/7')).text(), 'outer');
      outer();
      // A disposer called again removes nothing of a later registration.
      const again = server.addRawPath({ path: '/suite/orders/7', handle: answer('again') });
      onTestFinished(again);
      inner();
      assert.equal(await (await call('/orders/7')).text(), 'again');
      again();
      const routed = await call('/orders/7');
      assert.equal(routed.status, 200);
      assert.match(routed.headers.get('content-type') ?? '', /^application\/json/);
    });

    test('[server-t665] a raw handler that throws or rejects fails that request with the error answer, never the process', async () => {
      if (!server.canServeRaw) {
        return;
      }
      const thrown = server.addRawPath({
        path: '/suite/raw-thrown',
        handle: () => {
          throw new BaseError('a broken raw handler');
        },
      });
      const rejected = server.addRawPath({
        path: '/suite/raw-rejected',
        handle: () => Promise.reject(new BaseError('a broken raw handler')),
      });
      onTestFinished(() => {
        thrown();
        rejected();
      });
      for (const target of ['/raw-thrown', '/raw-rejected/x']) {
        const got = await call(target);
        assert.equal(got.status, 500);
        testMatch.like(await got.json(), { name: 'leyyo.core.InternalError' });
      }
      assert.equal((await call('/orders/7')).status, 200);
    });

    test('[server-t666] a raw path that is not a prefix below the server, or is under /leyyo/, is refused on every server', () => {
      const handle = (): void => undefined;
      for (const bad of ['/', '/suite', '/suite/', 'suite/raw', '/suite/raw?x=1', '/suite//raw']) {
        assert.throws(
          () => {
            server.addRawPath({ path: bad, handle });
          },
          testMatch.error({ code: 'leyyo.http.invalid-raw-path' }),
          bad,
        );
      }
      assert.throws(
        () => {
          server.addRawPath({ path: '/suite/leyyo/raw', handle });
        },
        testMatch.error({ code: 'leyyo.http.reserved-path' }),
      );
    });

    test('[server-t667] a target the server refuses below a raw path is answered 400 by the server, not handed on', async () => {
      if (!server.canServeRaw) {
        return;
      }
      let calls = 0;
      const remove = server.addRawPath({
        path: '/suite/raw-target',
        handle: (_request: IncomingMessage, response: ServerResponse) => {
          calls++;
          response.end('raw');
        },
      });
      onTestFinished(remove);
      const head = await rawGet(origin, '/suite/raw-target/%2e%2e/orders/7');
      assert.match(head, /^HTTP\/1\.1 400 /);
      assert.equal(calls, 0);
      assert.equal(await (await call('/raw-target/ok')).text(), 'raw');
      assert.equal(calls, 1);
    });

    test(`[server-t98] a body of an unknown media type reaches the handler as its bytes`, async () => {
      const scanned = await call('/orders/scan', {
        method: 'POST',
        headers: { 'content-type': 'application/grpc-web+proto' },
        body: new Uint8Array([0, 0, 0, 0, 3, 1, 2, 3]),
      });
      assert.equal(scanned.status, 200);
      testMatch.same(await scanned.json(), { size: 8, isBytes: true });
    });

    test(`[server-t345] the handler sees the raw body byte for byte, as JSON, as a form and as text`, async () => {
      const cases: [string, string][] = [
        ['application/json', '{ "a" :1,\n  "b": "ğ" }'],
        ['application/x-www-form-urlencoded', 'b=2&a=1&a=%20'],
        ['text/plain; charset=utf-8', '  spaced  ğ '],
      ];
      for (const [type, body] of cases) {
        const answer = await call('/orders/raw', {
          method: 'POST',
          headers: { 'content-type': type },
          body,
        });
        assert.equal(answer.status, 200, type);
        assert.equal(await answer.json(), body, type);
      }
    });

    test(`[server-t388] the peer is the socket's address, whatever the client writes in X-Forwarded-For or Forwarded`, async () => {
      const expected = options.peer ?? '127.0.0.1';
      const plain = await call('/orders/7/peer');
      assert.equal(plain.status, 200);
      assert.equal(await plain.json(), expected);
      // A new address on every request would get around a rate limit keyed on it.
      for (const forwarded of ['6.6.6.6', '6.6.6.6, 7.7.7.7', expected]) {
        const answer = await call('/orders/7/peer', {
          headers: {
            'x-forwarded-for': forwarded,
            forwarded: `for=${forwarded.split(',')[0] ?? ''}`,
            'x-real-ip': '6.6.6.6',
          },
        });
        assert.equal(answer.status, 200, forwarded);
        assert.equal(await answer.json(), expected, forwarded);
      }
    });

    test(`[server-t99] picks the version of a route by the media types and names it in the answer`, async () => {
      const send = (headers: Record<string, string>): Promise<Response> =>
        call('/orders', { method: 'POST', headers, body: JSON.stringify({ title: 'v' }) });
      const one = await send({ 'content-type': 'application/json' });
      assert.equal(one.status, 201);
      assert.equal(one.headers.get('content-type'), 'application/json; charset=utf-8');
      assert.ok(one.headers.get('vary')?.includes('Accept'));
      testMatch.same(await one.json(), { id: 9, title: 'v' });
      const two = await send({ 'content-type': 'application/json; version=2' });
      assert.equal(two.status, 201);
      assert.equal(two.headers.get('content-type'), 'application/json; charset=utf-8; version=2');
      testMatch.same(await two.json(), { id: 2, title: 'v' });
      const accepted = await send({
        'content-type': 'application/json',
        accept: 'application/json; version=2',
      });
      testMatch.same(await accepted.json(), { id: 2, title: 'v' });
      const unsupported = await send({ 'content-type': 'application/json; version=3' });
      assert.equal(unsupported.status, 415);
      const unacceptable = await call('/orders/1', {
        headers: { accept: 'application/json; version=3' },
      });
      assert.equal(unacceptable.status, 406);
    });

    test(`[server-t100] a redirect answers its status and Location without a body`, async () => {
      const paid = await call('/orders/7/pay', { method: 'POST', redirect: 'manual' });
      assert.equal(paid.status, 303);
      assert.equal(paid.headers.get('location'), '/suite/orders/7');
      assert.equal(await paid.text(), '');
    });

    test(`[server-t325] a redirect to an address with characters above U+007E sends them percent-encoded as UTF-8`, async () => {
      const paid = await call('/orders/8/pay', { method: 'POST', redirect: 'manual' });
      assert.equal(paid.status, 303);
      assert.equal(
        paid.headers.get('location'),
        '/suite/%C5%9Fehir/%C4%B0stanbul?q=%C3%BC&r=%20x#%C4%9F',
      );
    });

    test(`[server-t326] a path with routes of other methods answers 405 with Allow, OPTIONS 204 with Allow, HEAD the GET route without a body`, async () => {
      const refused = await call('/orders', { method: 'PUT' });
      assert.equal(refused.status, 405);
      assert.equal(refused.headers.get('allow'), 'GET, HEAD, POST, OPTIONS');
      testMatch.like(await refused.json(), { name: 'leyyo.core.MethodNotAllowedError' });
      const options = await call('/orders/7', { method: 'OPTIONS' });
      assert.equal(options.status, 204);
      assert.equal(options.headers.get('allow'), 'GET, HEAD, DELETE, OPTIONS');
      const head = await call('/orders/7', { method: 'HEAD' });
      assert.equal(head.status, 200);
      assert.ok(head.headers.get('content-type')?.includes('application/json'));
      assert.equal(await head.text(), '');
      // A path without any route stays 404.
      assert.equal((await call('/nothing-here', { method: 'PUT' })).status, 404);
    });

    test(`[server-t327] the request's signal aborts with ClientGoneError when the client leaves before the answer`, async () => {
      if (send !== undefined) {
        // A function platform has no connection of its own to watch.
        return;
      }
      const abort = new AbortController();
      const asked = fetch(`${origin}/suite/orders/7/wait`, { signal: abort.signal });
      await testTool.settle(50);
      abort.abort();
      await assert.rejects(asked);
      await vi.waitFor(
        () => {
          assert.ok(waiting.reason instanceof ClientGoneError);
          assert.notEqual(waiting.isContextAborted, false);
        },
        { timeout: 1000, interval: 10 },
      );
    });

    test(`[server-t101] serves static files with their type, caching, ETag and 304`, async () => {
      const css = await call('/static/app.css', { headers: { origin: APP } });
      assert.equal(css.status, 200);
      assert.equal(css.headers.get('content-type'), 'text/css; charset=utf-8');
      assert.equal(css.headers.get('cache-control'), 'public, max-age=300');
      assert.equal(css.headers.get('accept-ranges'), 'bytes');
      assert.equal(css.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(css.headers.get('access-control-allow-origin'), APP);
      assert.notEqual(css.headers.get('last-modified'), null);
      const etag = css.headers.get('etag') ?? '';
      assert.match(etag, /^"[\w-]+"$/);
      assert.equal(await css.text(), 'body{color:red}');
      const again = await call('/static/app.css', { headers: { 'if-none-match': etag } });
      assert.equal(again.status, 304);
      assert.equal(again.headers.get('etag'), etag);
      assert.equal(await again.text(), '');
      const hashed = await call('/static/app.3f2a9c.js');
      assert.equal(hashed.headers.get('content-type'), 'text/javascript; charset=utf-8');
      assert.equal(hashed.headers.get('cache-control'), 'public, max-age=31536000, immutable');
      assert.equal(await hashed.text(), 'run();');
      const head = await call('/static/docs/guide.txt', { method: 'HEAD' });
      assert.equal(head.status, 200);
      assert.equal(head.headers.get('content-type'), 'text/plain; charset=utf-8');
      assert.equal(head.headers.get('content-length'), '10');
      assert.equal(await head.text(), '');
    });

    test(`[server-t102] answers ranges of a static file (206, 416); If-Range of another version gets it all`, async () => {
      const part = await call('/static/docs/guide.txt', { headers: { range: 'bytes=2-5' } });
      assert.equal(part.status, 206);
      assert.equal(part.headers.get('content-range'), 'bytes 2-5/10');
      assert.equal(await part.text(), '2345');
      const tail = await call('/static/docs/guide.txt', { headers: { range: 'bytes=-3' } });
      assert.equal(tail.status, 206);
      assert.equal(await tail.text(), '789');
      const open = await call('/static/docs/guide.txt', { headers: { range: 'bytes=8-' } });
      assert.equal(await open.text(), '89');
      const outside = await call('/static/docs/guide.txt', { headers: { range: 'bytes=20-' } });
      assert.equal(outside.status, 416);
      assert.equal(outside.headers.get('content-range'), 'bytes */10');
      testMatch.like(await outside.json(), { name: 'leyyo.http.FileRangeError' });
      const stale = await call('/static/docs/guide.txt', {
        headers: { range: 'bytes=2-5', 'if-range': '"other"' },
      });
      assert.equal(stale.status, 200);
      assert.equal(await stale.text(), '0123456789');
    });

    test(`[server-t103] never lists a folder, leaves the folder, shows a hidden file or takes a POST`, async () => {
      for (const missing of [
        '/static/sub',
        '/static/sub/',
        '/static/..%2Fsecret.txt',
        '/static/sub/..%5C..%5Csecret.txt',
        '/static/.env',
        '/static/missing.css',
        '/static',
      ]) {
        const answer = await call(missing);
        assert.equal(answer.status, 404, missing);
        testMatch.like(await answer.json(), { name: 'leyyo.http.RouteNotFoundError' });
      }
      assert.equal(await (await call('/static/sub/inner.txt')).text(), 'inner');
      assert.equal((await call('/static/app.css', { method: 'POST' })).status, 404);
    });

    test(`[server-t104] a path parameter that is not valid percent-encoding answers 400`, async () => {
      const bad = await call('/orders/%E0%A4%A');
      assert.equal(bad.status, 400);
      assert.equal((await call('/orders/7')).status, 200);
    });

    test(`[server-t105] a 404 never repeats the query of the request`, async () => {
      const missing = await call('/nothing?token=s3cret');
      assert.equal(missing.status, 404);
      const text = await missing.text();
      assert.ok(text.includes('/suite/nothing'));
      assert.ok(!text.includes('s3cret'));
    });

    test(`[server-t106] the fields of a multipart form count against bodyLimitBytes`, async () => {
      const form = new FormData();
      form.append('caption', 'x'.repeat(300));
      form.append('image', new Blob(['png!'], { type: 'image/png' }), 'a.png');
      const large = await call('/orders/1/avatar', { method: 'POST', body: form });
      assert.equal(large.status, 413);
    });

    test(`[server-t107] a header Node refuses to write answers 500, and the server goes on`, async () => {
      if (send !== undefined) {
        // A platform writes no headers itself.
        return;
      }
      for (const orderId of [1, 2]) {
        const tag = await call(`/orders/${String(orderId)}/tag`);
        assert.equal(tag.status, 500);
        assert.equal(tag.headers.get('order-tag'), null);
        assert.equal(tag.headers.get('injected'), null);
        // The standard error answer, never the framework's own with Node's message.
        testMatch.like(await tag.json(), { name: 'leyyo.core.InternalError' });
      }
      assert.equal((await call('/orders/7')).status, 200);
    });

    test(`[server-t108] a request target that is not a URL answers 400, and the server goes on`, async () => {
      if (send !== undefined) {
        return;
      }
      const url = new URL(origin);
      const head = await rawRequest(
        origin,
        `GET http://[x/suite/orders/7 HTTP/1.1\r\nHost: ${url.host}\r\nConnection: close\r\n\r\n`,
      );
      assert.match(head, /^HTTP\/1\.1 4\d\d /);
      const upgrade = await rawRequest(
        origin,
        `GET http://[x/suite/echo HTTP/1.1\r\nHost: ${url.host}\r\nConnection: Upgrade\r\nUpgrade: echo\r\n\r\n`,
      );
      assert.match(upgrade, /^HTTP\/1\.1 400 /);
      assert.equal((await call('/orders/7')).status, 200);
    });

    test(`[server-t109] a client that leaves mid-upload never stops the server`, async () => {
      if (send !== undefined) {
        return;
      }
      const url = new URL(origin);
      await new Promise<void>((resolve, reject) => {
        const socket = connect(Number(url.port), url.hostname, () => {
          socket.write(
            `POST /suite/orders/1/avatar HTTP/1.1\r\nHost: ${url.host}\r\n` +
              'Content-Type: multipart/form-data; boundary=b\r\nContent-Length: 100000\r\n\r\n' +
              '--b\r\nContent-Disposition: form-data; name="image"; filename="a.png"\r\n' +
              'Content-Type: image/png\r\n\r\npng',
          );
          setTimeout(() => {
            socket.destroy();
            resolve();
          }, 30);
        });
        socket.on('error', reject);
      });
      await testTool.settle(30);
      assert.equal((await call('/orders/7')).status, 200);
    });

    test(`[server-t110] a static file that cannot be read answers 500`, async () => {
      if (send !== undefined || process.getuid?.() === 0) {
        // Root reads any file.
        return;
      }
      const locked = await call('/static/locked.txt');
      assert.equal(locked.status, 500);
      assert.equal((await call('/static/app.css')).status, 200);
    });

    test(`[server-t111] a client that resets a refused upgrade never stops the server`, async () => {
      if (send !== undefined || !server.canUpgrade) {
        return;
      }
      const url = new URL(origin);
      for (const target of ['/suite/other', 'http://[x/suite/echo']) {
        await resetUpgrade(
          origin,
          `GET ${target} HTTP/1.1\r\nHost: ${url.host}\r\nConnection: Upgrade\r\nUpgrade: echo\r\n\r\n`,
        );
      }
      await testTool.settle(30);
      assert.equal((await call('/orders/7')).status, 200);
    });

    test(`[server-t112] the files of a multipart form together count against uploadLimitBytes`, async () => {
      const large = await postForm('/uploads/spill', [
        ['small', 'x'.repeat(2500)],
        ['large', 'y'.repeat(2500)],
      ]);
      assert.equal(large.status, 413);
      testMatch.like(await large.json(), {
        name: 'leyyo.http.UploadTooLargeError',
        params: { maxSizeBytes: 4096 },
      });
      assert.equal((await call('/orders/7')).status, 200);
    });

    test(`[server-t113] a multipart form with more files than the limit answers 413`, async () => {
      // The files limit (100) comes far below the parts limit (1000), which only fields reach.
      const form = new FormData();
      // A field of one file takes one (nvl-1052), so a list field reaches the form's limit.
      for (let index = 0; index < 1001; index++) {
        form.append('files', new Blob([]), 'e.bin');
      }
      const many = await call('/uploads/many', { method: 'POST', body: form });
      assert.equal(many.status, 413);
      testMatch.like(await many.json(), {
        name: 'leyyo.http.TooManyFilesError',
        params: { limit: 100 },
      });
    });

    test(`[server-t114] a route without uploads takes a multipart form within bodyLimitBytes only`, async () => {
      // A function platform reads the body once the route is known too (server-490).
      const form = new FormData();
      form.append('text', 'hi');
      form.append('file', new Blob(['x'.repeat(1000)]), 'x.bin');
      const withFile = await call('/orders/4/notes', { method: 'POST', body: form });
      assert.equal(withFile.status, 400);
      testMatch.like(await withFile.json(), { name: 'leyyo.http.UnexpectedUploadError' });
      const long = new FormData();
      long.append('text', 'x'.repeat(1000));
      const large = await call('/orders/4/notes', { method: 'POST', body: long });
      assert.equal(large.status, 413);
      const small = new FormData();
      small.append('text', 'hi');
      assert.equal((await call('/orders/4/notes', { method: 'POST', body: small })).status, 200);
    });

    test(`[server-t115] an unreadable path answers the standard error with the security headers, never a stack`, async () => {
      const bad = await call('/orders/%E0%A4%A', { headers: { origin: APP } });
      assert.equal(bad.status, 400);
      if (options.isPathRefusedByPlatform === true) {
        return;
      }
      assert.equal(bad.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(bad.headers.get('access-control-allow-origin'), APP);
      const text = await bad.text();
      assert.ok(!text.includes('URIError'));
      assert.ok(!text.includes('node_modules'));
      testMatch.like(JSON.parse(text), { name: 'leyyo.http.InvalidPathError' });
    });

    test(`[server-t116] a target with empty, dot or backslash segments answers 400, upgrades too`, async () => {
      if (send !== undefined) {
        // A URL of the Fetch API resolves these before the platform sees them.
        return;
      }
      const url = new URL(origin);
      for (const target of [
        '/suite//orders/7',
        '//evil/suite/orders/7',
        '/suite/x/../orders/7',
        '/suite/x/%2e%2e/orders/7',
        '/suite/x/.%2E/orders/7',
        '/suite/./orders/7',
        '/suite/x\\..\\orders/7',
        'http://localhost/suite/x/../orders/7',
      ]) {
        const head = await rawRequest(
          origin,
          `GET ${target} HTTP/1.1\r\nHost: ${url.host}\r\nConnection: close\r\n\r\n`,
        );
        assert.match(head, /^HTTP\/1\.1 400 /, target);
      }
      if (server.canUpgrade) {
        assert.match(await upgradeTo(origin, '/suite/x/../echo'), /^HTTP\/1\.1 400 /);
        assert.match(await upgradeTo(origin, '/suite/echo'), /^HTTP\/1\.1 101 /);
      }
      assert.equal((await call('/orders/7')).status, 200);
    });

    test(`[server-t117] a stream whose client left before it was written is stopped`, async () => {
      if (send !== undefined) {
        return;
      }
      // The call of a stream ends with the stream (its duration, its call-scoped release); a
      // stream never written must end too.
      const ended: string[] = [];
      pipeline.configure({
        onDuration: (report: DurationReport) => {
          ended.push(report.target);
        },
      });
      onTestFinished(() => {
        pipeline.$testReset();
      });
      const calls = late.calls;
      const abort = new AbortController();
      const pending = fetch(`${origin}/suite/orders/1/late`, { signal: abort.signal }).catch(
        () => undefined,
      );
      // The client leaves while the handler runs.
      const startedCalls = (): number => late.calls;
      await vi.waitFor(
        () => {
          assert.equal(startedCalls(), calls + 1);
        },
        { timeout: 1000, interval: 5 },
      );
      abort.abort();
      await pending;
      await vi.waitFor(
        () => {
          assert.equal(
            ended.some((target) => target.includes('late')),
            true,
          );
        },
        { timeout: 1000, interval: 10 },
      );
      assert.equal((await call('/orders/7')).status, 200);
    });

    test(`[server-t118] the server times out slow requests, headers and idle connections`, () => {
      const native = send === undefined ? options.nodeServer?.(server) : undefined;
      if (native === undefined) {
        return;
      }
      assert.equal(native.requestTimeout, 120_000);
      assert.equal(native.headersTimeout, 60_000);
      assert.equal(native.keepAliveTimeout, 72_000);
      // A quarter of the headers limit: Node's own 30 s let a 60 s limit act after 90 s.
      const checked = native as typeof native & { connectionsCheckingInterval: number };
      assert.equal(checked.connectionsCheckingInterval, 15_000);
    });

    test(`[server-t119] gRPC-Web bodies reach the handler as their bytes, JSON ones too`, async () => {
      const scanned = await call('/orders/scan', {
        method: 'POST',
        headers: { 'content-type': 'application/grpc-web+json' },
        body: new Uint8Array([0, 0, 0, 0, 2, 123, 125]),
      });
      assert.equal(scanned.status, 200);
      testMatch.same(await scanned.json(), { size: 7, isBytes: true });
    });

    test(`[server-t120] a body far over the limit is answered 413, not with a reset, and the connection stays usable`, async () => {
      if (send !== undefined) {
        return;
      }
      const json = await streamPost(`${origin}/suite/orders`, 'application/json', 2 * 1024 * 1024);
      assert.equal(json.status, 413);
      testMatch.like(JSON.parse(json.body), { name: 'leyyo.http.BodyTooLargeError' });
      const boundary = 'suite-boundary';
      const head = `--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n`;
      const form = await streamPost(
        `${origin}/suite/orders/1/avatar`,
        `multipart/form-data; boundary=${boundary}`,
        2 * 1024 * 1024,
        head,
        `\r\n--${boundary}--\r\n`,
      );
      assert.equal(form.status, 413);
      testMatch.like(JSON.parse(form.body), { name: 'leyyo.http.UploadTooLargeError' });
      const after = await call('/orders/2');
      assert.equal(after.status, 200);
    });

    test(`[server-t121] a header Node refuses on a platform that writes it answers the standard 500, never the platform's crash text`, async () => {
      if (send === undefined || options.isHeaderWrittenByProvider !== true) {
        // The listening servers have server-t107; the other platforms write no headers.
        return;
      }
      for (const orderId of [1, 2]) {
        const tag = await call(`/orders/${String(orderId)}/tag`);
        assert.equal(tag.status, 500);
        assert.equal(tag.headers.get('order-tag'), null);
        testMatch.like(await tag.json(), { name: 'leyyo.core.InternalError' });
      }
      assert.equal((await call('/orders/7')).status, 200);
    });

    test(`[server-t122] a failure of the listening server is logged, never an uncaught error, and the server goes on`, async () => {
      const native = send === undefined ? options.nodeServer?.(server) : undefined;
      if (native === undefined) {
        return;
      }
      const lines: unknown[][] = [];
      // `error` is a getter that gives the method; typed as a plain property to spy on its getter.
      const proto = Logger.prototype as unknown as { readonly error: unknown };
      const logged = vi.spyOn(proto, 'error', 'get').mockReturnValue((...args: unknown[]) => {
        lines.push(args);
      });
      onTestFinished(() => {
        logged.mockRestore();
      });
      // What an `accept` that runs out of file descriptors emits on a listening server.
      native.emit('error', Object.assign(Object.create(null) as object, { code: 'EMFILE' }));
      native.emit('error', Object.assign(Object.create(null) as object, { code: 'EMFILE' }));
      assert.equal(lines.filter((l) => l[0] === 'the http server failed').length, 2);
      assert.equal((await call('/orders/7')).status, 200);
    });

    test(`[server-t531] a stream read to its end logs no warning`, async () => {
      if (send !== undefined) {
        return;
      }
      const lines: unknown[][] = [];
      // `warn` is a getter that gives the method; typed as a plain property to spy on its getter.
      const proto = Logger.prototype as unknown as { readonly warn: unknown };
      const logged = vi.spyOn(proto, 'warn', 'get').mockReturnValue((...args: unknown[]) => {
        lines.push(args);
      });
      onTestFinished(() => {
        logged.mockRestore();
      });
      for (const path of ['/downloads/1/lines', '/downloads/big', '/orders/1/events']) {
        const res = await call(path);
        assert.equal(res.status, 200, path);
        await res.arrayBuffer();
      }
      await testTool.settle(50);
      testMatch.same(
        lines.filter((l) => String(l[0]).startsWith('a stream')),
        [],
      );
    });

    test(
      `[server-t123] a client that stops reading a stream is cut after streamWriteStallMs; its producer stops and never runs ahead`,
      { timeout: 15_000 },
      async () => {
        if (send !== undefined) {
          // Buffering platforms read every item; nothing is written to a socket as it comes.
          return;
        }
        assert.equal(server.streamWriteStallMs, 1_000);
        flood.produced = 0;
        flood.isStopped = false;
        const lines: unknown[][] = [];
        // `warn` is a getter that gives the method; typed as a plain property to spy on its getter.
        const proto = Logger.prototype as unknown as { readonly warn: unknown };
        const logged = vi.spyOn(proto, 'warn', 'get').mockReturnValue((...args: unknown[]) => {
          lines.push(args);
        });
        onTestFinished(() => {
          logged.mockRestore();
        });
        const url = new URL(origin);
        const socket = connect(Number(url.port), url.hostname);
        onTestFinished(() => {
          socket.destroy();
        });
        socket.on('error', () => undefined);
        const closed = new Promise<void>((resolve) => {
          socket.once('close', () => {
            resolve();
          });
        });
        const startedAt = Date.now();
        socket.write(`GET /suite/orders/98/events HTTP/1.1\r\nHost: ${url.host}\r\n\r\n`);
        // The first bytes, then nothing more is read: the socket's buffers fill and stay full.
        await new Promise<void>((resolve) => {
          socket.once('data', () => {
            socket.pause();
            resolve();
          });
        });
        await vi.waitFor(
          () => {
            assert.equal(flood.isStopped, true);
          },
          { timeout: 8_000, interval: 20 },
        );
        const tookMs = Date.now() - startedAt;
        assert.ok(tookMs >= 1_000, String(tookMs));
        // The server ended the connection: what was sent before is read, then it closes.
        socket.resume();
        await closed;
        // Backpressure held the producer: far fewer items than the time would allow.
        assert.ok(flood.produced * 64 * 1024 < 64 * 1024 * 1024, String(flood.produced));
        assert.equal(
          lines.filter((l) => l[0] === 'a stream was stopped, its client read nothing').length,
          1,
        );
        assert.equal((await call('/orders/7')).status, 200);
      },
    );

    // The last test: it closes the server.
    test(`[server-t124] close stops an endless stream and cuts an open upgraded socket after drainTimeoutMs instead of waiting forever`, async () => {
      if (send !== undefined) {
        return;
      }
      endless.isStopped = false;
      const res = await fetch(`${origin}/suite/orders/99/events`);
      const reader = res.body?.getReader();
      assert.equal((await reader?.read())?.done, false);
      // An upgraded socket whose owner (a WebSocket server) has not closed it yet.
      const held = server.canUpgrade ? await holdUpgrade(server, origin) : undefined;
      const startedAt = Date.now();
      await httpServer.close();
      assert.ok(Date.now() - startedAt < 3000);
      if (held !== undefined) {
        await held.closed;
      }
      // Read through a function: the flag changes in the handler, out of the test's sight.
      const isStopped = (): boolean => endless.isStopped;
      await vi.waitFor(
        () => {
          assert.equal(isStopped(), true);
        },
        { timeout: 1000, interval: 10 },
      );
      await reader?.cancel().catch(() => undefined);
    });
  });

  // After [x.1] closed the shared server: each test here closes a server of its own.
  describe(`drain on close`, () => {
    const drainTimeoutMs = 5_000;
    let drained = '';

    beforeEach(async () => {
      if (send !== undefined) {
        return;
      }
      await httpServer.close();
      httpServer.$testReset();
      provider.$testClear('http-server');
      server = attach({ port: 0, host: '127.0.0.1', contextPath: 'suite', drainTimeoutMs });
      httpServer.mount({ controllers: [SuiteSlowController] });
      const address = await server.listen();
      drained = `http://127.0.0.1:${String(address.port)}/suite`;
    });

    test(`[server-t372] close lets a request in flight on a keep-alive connection finish, then closes that connection at once instead of waiting drainTimeoutMs`, async () => {
      if (send !== undefined) {
        return;
      }
      slow.delayMs = 300;
      const answering = keepAliveGet(`${drained}/orders/7/slow`);
      await testTool.settle(50);
      const startedAt = Date.now();
      await httpServer.close();
      const closedAfterMs = Date.now() - startedAt;
      const answer = await answering;
      assert.equal(answer.status, 200);
      assert.equal((JSON.parse(answer.body) as { title: string }).title, 'slow');
      // Told not to reuse the connection, and the server closed it right after the answer.
      assert.equal(answer.connection, 'close');
      assert.ok((await answer.closed) - answer.endedAt < 500);
      assert.ok(closedAfterMs < drainTimeoutMs / 2, String(closedAfterMs));
    });

    test(`[server-t723] close ends a connection that never sent a byte at once, and still answers a half-sent request`, async () => {
      if (send !== undefined) {
        return;
      }
      slow.delayMs = 0;
      const { port, pathname } = new URL(drained);
      const open = async (): Promise<{
        readonly closed: Promise<string>;
        write(text: string): void;
      }> => {
        const socket = connect(Number(port), '127.0.0.1');
        let text = '';
        socket.on('data', (chunk: Buffer) => {
          text += chunk.toString();
        });
        socket.on('error', () => undefined);
        const closed = new Promise<string>((resolve) => {
          socket.once('close', () => {
            resolve(text);
          });
        });
        await new Promise<void>((resolve) => {
          socket.once('connect', () => {
            resolve();
          });
        });
        return {
          closed,
          write: (part) => {
            socket.write(part);
          },
        };
      };
      const unused = await open();
      const half = await open();
      half.write(`GET ${pathname}/orders/7/slow HTTP/1.1\r\nHost: x\r\n`);
      await testTool.settle(50);
      const startedAt = Date.now();
      const closing = httpServer.close();
      assert.equal(await unused.closed, '');
      assert.ok(Date.now() - startedAt < 500, String(Date.now() - startedAt));
      half.write('\r\n');
      // Answered, never cut; Fastify answers what completes during its close with its own 503.
      assert.match(await half.closed, /^HTTP\/1\.1 (200|503) /);
      await closing;
      const closedAfterMs = Date.now() - startedAt;
      assert.ok(closedAfterMs < drainTimeoutMs / 2, String(closedAfterMs));
    });

    test(`[server-t373] close given less time than drainTimeoutMs (a drain hook's limit) cuts the running requests within that time`, async () => {
      if (send !== undefined) {
        return;
      }
      slow.delayMs = 3_000;
      const answering = keepAliveGet(`${drained}/orders/7/slow`).catch((e: unknown) => e);
      await testTool.settle(50);
      const startedAt = Date.now();
      await httpServer.close({ timeoutMs: 1_000 });
      const closedAfterMs = Date.now() - startedAt;
      assert.ok(closedAfterMs < 1_000, String(closedAfterMs));
      assert.ok(closedAfterMs >= 800, String(closedAfterMs));
      // The request was cut: its connection closed without an answer.
      assert.ok((await answering) instanceof Error);
    });

    test(`[server-t762] the forced close at the end of the drain time leaves the signal of a running call alone, so its outgoing calls are not cut`, async () => {
      if (send !== undefined) {
        return;
      }
      slow.delayMs = 1_500;
      const answering = keepAliveGet(`${drained}/orders/7/slow`).catch((e: unknown) => e);
      await testTool.settle(50);
      await httpServer.close({ timeoutMs: 400 });
      assert.ok((await answering) instanceof Error);
      await testTool.settle(50);
      assert.equal(slow.signals.length, 3);
      assert.deepEqual(
        slow.signals.map((s) => s?.aborted),
        [false, false, false],
      );
    });

    test(`[server-t763] a client that leaves while the server drains still aborts the signal of its call`, async () => {
      if (send !== undefined) {
        return;
      }
      slow.delayMs = 1_000;
      const abort = new AbortController();
      const asked = fetch(`${drained}/orders/7/slow`, { signal: abort.signal });
      await testTool.settle(50);
      const closing = httpServer.close();
      abort.abort();
      await assert.rejects(asked);
      await closing;
      await testTool.settle(50);
      assert.equal(slow.signals.length, 3);
      assert.ok(slow.signals.every((s) => s?.reason instanceof ClientGoneError));
    });
  });

  // Each test here closes the shared server and starts one with short limits.
  describe(`slow clients`, () => {
    let slowOrigin = '';

    beforeEach(async () => {
      if (send !== undefined) {
        return;
      }
      await httpServer.close();
      httpServer.$testReset();
      provider.$testClear('http-server');
      server = attach({
        port: 0,
        host: '127.0.0.1',
        contextPath: 'suite',
        headersTimeoutMs: 400,
        requestTimeoutMs: 800,
        maxConnections: 50,
        streamWriteStallMs: 300,
      });
      httpServer.mount({ controllers: [SuiteSlowController] });
      const address = await server.listen();
      slowOrigin = `http://127.0.0.1:${String(address.port)}`;
    });

    test(`[server-t545] a limit below 30 s is looked at a quarter of it apart, and the most connections is set`, () => {
      const native = send === undefined ? options.nodeServer?.(server) : undefined;
      if (native === undefined) {
        return;
      }
      const checked = native as typeof native & { connectionsCheckingInterval: number };
      assert.equal(checked.connectionsCheckingInterval, 250);
      assert.equal(native.maxConnections, 50);
    });

    test(
      `[server-t547] a whole answer its client does not read is cut after streamWriteStallMs, logged once`,
      { timeout: 30_000 },
      async () => {
        if (send !== undefined || options.nodeServer?.(server) === undefined) {
          return;
        }
        const lines: unknown[][] = [];
        const proto = Logger.prototype as unknown as { readonly warn: unknown };
        const logged = vi.spyOn(proto, 'warn', 'get').mockReturnValue((...args: unknown[]) => {
          lines.push([
            ...args,
            asl.correlationId,
            `${httpCall.method ?? ''} ${httpCall.path ?? ''}`,
          ]);
        });
        // Far more than the socket buffers of both sides hold.
        slow.title = 'x'.repeat(32 * 1024 * 1024);
        onTestFinished(() => {
          logged.mockRestore();
          slow.title = 'slow';
        });
        const url = new URL(slowOrigin);
        const startedAt = Date.now();
        const socket = connect(Number(url.port), url.hostname, () => {
          socket.write(
            // No Correlation-Id: the server makes one and sends it in the head.
            `GET /suite/orders/7/slow?secret=1 HTTP/1.1\r\nHost: ${url.host}\r\n\r\n`,
          );
          // Reads nothing: the answer stays in the buffers (a paused socket never sees the close).
          socket.pause();
        });
        socket.on('error', () => undefined);
        onTestFinished(() => {
          socket.destroy();
        });
        await vi.waitFor(
          () => {
            assert.ok(lines.some((l) => l[0] === 'an answer was cut, its client read nothing'));
          },
          { timeout: 10_000, interval: 20 },
        );
        const tookMs = Date.now() - startedAt;
        assert.ok(tookMs < 10_000, String(tookMs));
        const cut = lines.filter((l) => l[0] === 'an answer was cut, its client read nothing');
        assert.equal(cut.length, 1);
        testMatch.like(cut[0]?.[1], { status: 200 });
        // In a context of the call: the method and path, never the query, and the correlation id
        // of the head the client got (written with writeHead, which getHeader does not see).
        assert.equal(cut[0]?.[3], 'GET /suite/orders/7/slow');
        let head = '';
        socket.setEncoding('latin1');
        socket.on('data', (chunk: string) => {
          if (!head.includes('\r\n\r\n')) {
            head += chunk.slice(0, 4096);
          }
        });
        socket.resume();
        await vi.waitFor(() => {
          assert.ok(head.includes('\r\n\r\n'));
        });
        const sent = /^correlation-id:\s*(\S+)/im.exec(head)?.[1];
        assert.ok(sent !== undefined, head);
        assert.equal(cut.at(0)?.[2], sent);
      },
    );

    test(`[server-t556] a body that does not arrive in time is answered 408 in the call's context, with its correlation id and route`, async () => {
      if (send !== undefined || options.nodeServer?.(server) === undefined) {
        return;
      }
      const lines: unknown[][] = [];
      const proto = Logger.prototype as unknown as { readonly warn: unknown };
      const logged = vi.spyOn(proto, 'warn', 'get').mockReturnValue((...args: unknown[]) => {
        lines.push([...args, asl.correlationId, `${httpCall.method ?? ''} ${httpCall.path ?? ''}`]);
      });
      onTestFinished(() => {
        logged.mockRestore();
      });
      const url = new URL(slowOrigin);
      const answer = await new Promise<string>((resolve, reject) => {
        const socket = connect(Number(url.port), url.hostname, () => {
          // The headers end, the body never comes in full.
          socket.write(
            `POST /suite/orders/7/slow HTTP/1.1\r\nHost: ${url.host}\r\nCorrelation-Id: slow-body-556\r\nContent-Type: application/octet-stream\r\nContent-Length: 10\r\n\r\nab`,
          );
        });
        let text = '';
        socket.setEncoding('utf8');
        socket.on('data', (chunk: string) => {
          text += chunk;
        });
        socket.on('error', reject);
        socket.on('close', () => {
          resolve(text);
        });
      });
      const [head = '', body = ''] = answer.split('\r\n\r\n');
      assert.match(head, /^HTTP\/1\.1 408 /);
      testMatch.like(JSON.parse(body), {
        name: 'leyyo.http.RequestTooSlowError',
        params: { limitMs: 800 },
        correlation: 'slow-body-556',
      });
      const cut = lines.filter(
        (l) => l[0] === 'a request did not arrive within its limit; answered 408 and closed',
      );
      assert.equal(cut.length, 1);
      testMatch.like(cut[0]?.[1], { part: 'body' });
      assert.equal(cut[0]?.[2], 'slow-body-556');
      assert.equal(cut.at(0)?.[3], 'POST /suite/orders/7/slow');
    });

    test(`[server-t546] headers that do not arrive in time are answered 408 in the error shape of leyyo within the limit, logged once`, async () => {
      if (send !== undefined || options.nodeServer?.(server) === undefined) {
        return;
      }
      const lines: unknown[][] = [];
      const proto = Logger.prototype as unknown as { readonly warn: unknown };
      const logged = vi.spyOn(proto, 'warn', 'get').mockReturnValue((...args: unknown[]) => {
        lines.push(args);
      });
      onTestFinished(() => {
        logged.mockRestore();
      });
      const url = new URL(slowOrigin);
      const startedAt = Date.now();
      const answer = await new Promise<string>((resolve, reject) => {
        const socket = connect(Number(url.port), url.hostname, () => {
          // The headers never end: no empty line.
          socket.write(`GET /suite/orders/7/slow HTTP/1.1\r\nHost: ${url.host}\r\n`);
        });
        let text = '';
        socket.setEncoding('utf8');
        socket.on('data', (chunk: string) => {
          text += chunk;
        });
        socket.on('error', reject);
        socket.on('close', () => {
          resolve(text);
        });
      });
      const tookMs = Date.now() - startedAt;
      // Node looked every 30 s before: the answer came after 30 s whatever the limit.
      assert.ok(tookMs < 2_000, String(tookMs));
      assert.ok(tookMs >= 400, String(tookMs));
      const [head = '', body = ''] = answer.split('\r\n\r\n');
      assert.match(head, /^HTTP\/1\.1 408 /);
      testMatch.like(JSON.parse(body), {
        name: 'leyyo.http.RequestTooSlowError',
        params: { limitMs: 400 },
      });
      const cut = lines.filter(
        (l) => l[0] === 'a request did not arrive within its limit; answered 408 and closed',
      );
      assert.equal(cut.length, 1);
    });

    test(`[server-t703] headers that do not arrive in time are answered in the context the server was told to listen in: its correlation id in the body and the warning, no services`, async () => {
      if (send !== undefined || options.nodeServer?.(server) === undefined) {
        return;
      }
      // Listens again, in a context of the application.
      await httpServer.close();
      httpServer.$testReset();
      provider.$testClear('http-server');
      server = attach({ port: 0, host: '127.0.0.1', contextPath: 'suite', headersTimeoutMs: 400 });
      httpServer.mount({ controllers: [SuiteSlowController] });
      const address = await asl.run('app', () => server.listen(), {
        correlationId: 'app-context-703',
      });
      const lines: unknown[][] = [];
      const proto = Logger.prototype as unknown as { readonly warn: unknown };
      const logged = vi.spyOn(proto, 'warn', 'get').mockReturnValue((...args: unknown[]) => {
        lines.push([...args, asl.kind, asl.correlationId]);
      });
      onTestFinished(() => {
        logged.mockRestore();
      });
      const answer = await new Promise<string>((resolve, reject) => {
        const socket = connect(address.port, '127.0.0.1', () => {
          // The headers never end: no empty line.
          socket.write(`GET /suite/orders/7/slow HTTP/1.1\r\nHost: 127.0.0.1\r\n`);
        });
        let text = '';
        socket.setEncoding('utf8');
        socket.on('data', (chunk: string) => {
          text += chunk;
        });
        socket.on('error', reject);
        socket.on('close', () => {
          resolve(text);
        });
      });
      const [head = '', text = ''] = answer.split('\r\n\r\n');
      assert.match(head, /^HTTP\/1\.1 408 /);
      const body = JSON.parse(text) as Record<string, unknown>;
      testMatch.like(body, {
        name: 'leyyo.http.RequestTooSlowError',
        correlation: 'app-context-703',
      });
      // An outside caller never gets the services of an error (nvl-t483).
      assert.equal('services' in body, false);
      const cut = lines.filter(
        (l) => l[0] === 'a request did not arrive within its limit; answered 408 and closed',
      );
      assert.equal(cut.length, 1);
      testMatch.like(cut[0]?.[1], { part: 'headers' });
      assert.deepEqual(cut[0]?.slice(2), ['app', 'app-context-703']);
      // A request still starts outside that context: it gets an id of its own.
      const reply = await fetch(`http://127.0.0.1:${String(address.port)}/suite/nothing-here`);
      const missing = (await reply.json()) as Record<string, unknown>;
      assert.notEqual(missing['correlation'], 'app-context-703');
    });

    /**
     * Listens again in a context of the application, with `limits`, and notes the lines of
     * `level` with the context they were written in.
     */
    async function listenInApp(
      correlationId: string,
      limits: { readonly maxConnections?: number; readonly maxPendingHeadersPerAddress?: number },
      levels: readonly ('warn' | 'error')[],
    ): Promise<{ readonly port: number; readonly linesOf: (message: string) => unknown[][] }> {
      await httpServer.close();
      httpServer.$testReset();
      provider.$testClear('http-server');
      server = attach({ port: 0, host: '127.0.0.1', contextPath: 'suite', ...limits });
      httpServer.mount({ controllers: [SuiteSlowController] });
      const { port } = await asl.run('app', () => server.listen(), { correlationId });
      const lines: unknown[][] = [];
      const proto = Logger.prototype as unknown as {
        readonly warn: unknown;
        readonly error: unknown;
      };
      for (const level of levels) {
        const logged = vi.spyOn(proto, level, 'get').mockReturnValue((message: unknown) => {
          lines.push([message, asl.kind, asl.correlationId]);
        });
        onTestFinished(() => {
          logged.mockRestore();
        });
      }
      return { port, linesOf: (message) => lines.filter((l) => l[0] === message) };
    }

    /** Opens a connection that sends nothing and is closed with the test. */
    function openIdle(port: number): Promise<void> {
      return new Promise((resolve) => {
        const socket = connect(port, '127.0.0.1', () => {
          resolve();
        });
        socket.on('error', () => undefined);
        onTestFinished(() => {
          socket.destroy();
        });
      });
    }

    test(`[server-t714] the warning of connections past maxConnections is written in the context the server was told to listen in`, async () => {
      if (send !== undefined || options.nodeServer?.(server) === undefined) {
        return;
      }
      const { port, linesOf } = await listenInApp('app-context-714', { maxConnections: 1 }, [
        'warn',
      ]);
      const message = 'connections past maxConnections were closed';
      await openIdle(port);
      await openIdle(port);
      await vi.waitFor(() => {
        assert.equal(linesOf(message).length, 1);
      });
      assert.deepEqual(linesOf(message)[0], [message, 'app', 'app-context-714']);
    });

    test(`[server-t715] the other lines of a server event, connections past maxPendingHeadersPerAddress, a failure of the server and of an upgrade, are written in that context too`, async () => {
      if (send !== undefined || options.nodeServer?.(server) === undefined) {
        return;
      }
      const { port, linesOf } = await listenInApp(
        'app-context-715',
        { maxPendingHeadersPerAddress: 1 },
        ['warn', 'error'],
      );
      server.addUpgrade({
        path: '/suite/broken-upgrade',
        handle: () => {
          throw new BaseError('broken upgrade');
        },
      });
      const status = await new Promise<string>((resolve, reject) => {
        const socket = connect(port, '127.0.0.1', () => {
          socket.write(
            'GET /suite/broken-upgrade HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n',
          );
        });
        socket.setEncoding('utf8');
        socket.on('data', resolve);
        socket.on('error', reject);
      });
      assert.match(status, /^HTTP\/1\.1 500 /);
      options.nodeServer(server)?.emit('error', new BaseError('no more files'));
      const refused =
        'connections still sending headers past maxPendingHeadersPerAddress were closed';
      await openIdle(port);
      await openIdle(port);
      await vi.waitFor(() => {
        assert.equal(linesOf(refused).length, 1);
      });
      for (const message of [refused, 'the http server failed', 'an upgrade failed']) {
        assert.deepEqual(linesOf(message), [[message, 'app', 'app-context-715']]);
      }
    });
  });
}

/** An answer read over a socket of its own (`keepAliveGet`). */
interface KeepAliveAnswer {
  readonly status: number;
  readonly connection: string | undefined;
  readonly body: string;
  /** When the answer ended, from `Date.now()`. */
  readonly endedAt: number;
  /** Settles when the server closed the connection (its socket closed). */
  readonly closed: Promise<number>;
}

/**
 * Sends a GET with `Connection: keep-alive` on a socket of its own, as a client that keeps its
 * connection open does; resolves with the answer once it is read.
 */
function keepAliveGet(url: string): Promise<KeepAliveAnswer> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { headers: { Connection: 'keep-alive' }, agent: false });
    req.on('error', reject);
    req.on('response', (res) => {
      const socket = res.socket;
      const closed = new Promise<number>((done) => {
        socket.once('close', () => {
          done(Date.now());
        });
      });
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        body += chunk;
      });
      res.on('end', () => {
        resolve({
          status: res.statusCode ?? 0,
          connection: res.headers.connection,
          body,
          endedAt: Date.now(),
          closed,
        });
      });
    });
    req.end();
  });
}

/** Sends an upgrade request with a raw socket and gives the first line of the answer. */
function upgradeTo(origin: string, path: string): Promise<string> {
  const url = new URL(origin);
  return rawRequest(
    origin,
    `GET ${path} HTTP/1.1\r\nHost: ${url.host}\r\nConnection: Upgrade\r\nUpgrade: echo\r\n\r\n`,
  );
}

/** Sends a GET of `path` as it is written, which `fetch` would normalize; the answer's bytes. */
function rawGet(origin: string, path: string): Promise<string> {
  const url = new URL(origin);
  return rawRequest(
    origin,
    `GET ${path} HTTP/1.1\r\nHost: ${url.host}\r\nConnection: close\r\n\r\n`,
  );
}

/**
 * Sends `request` as it is with a raw socket and resets the connection (TCP RST) as soon as the
 * server answers, as a client that goes away does; resolves once the socket closed.
 */
function resetUpgrade(origin: string, request: string): Promise<void> {
  const url = new URL(origin);
  return new Promise((resolve) => {
    const socket = connect(Number(url.port), url.hostname, () => {
      socket.write(request);
    });
    socket.on('error', () => undefined);
    socket.once('data', () => {
      socket.resetAndDestroy();
    });
    socket.on('close', () => {
      resolve();
    });
  });
}

/**
 * Adds an upgrade that switches protocols and then leaves the socket open, and opens one; resolves
 * once the switch was answered, with `closed`, which settles when the client's socket closed.
 */
async function holdUpgrade(
  server: HttpServerProvider,
  origin: string,
): Promise<{ readonly closed: Promise<void> }> {
  server.addUpgrade({
    path: '/suite/hold',
    handle: (_request, socket) => {
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: echo\r\nConnection: Upgrade\r\n\r\n',
      );
    },
  });
  const url = new URL(origin);
  return new Promise((resolve) => {
    const socket = connect(Number(url.port), url.hostname, () => {
      socket.write(
        `GET /suite/hold HTTP/1.1\r\nHost: ${url.host}\r\nConnection: Upgrade\r\nUpgrade: echo\r\n\r\n`,
      );
    });
    socket.on('error', () => undefined);
    const closed = new Promise<void>((done) => {
      socket.on('close', () => {
        done();
      });
    });
    socket.once('data', () => {
      resolve({ closed });
    });
  });
}

/** Sends `request` as it is with a raw socket and gives the first line of the answer. */
function rawRequest(origin: string, request: string): Promise<string> {
  const url = new URL(origin);
  return new Promise((resolve, reject) => {
    const socket = connect(Number(url.port), url.hostname, () => {
      socket.write(request);
    });
    let text = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      text += chunk;
    });
    socket.on('error', reject);
    socket.on('close', () => {
      resolve(text.split('\r\n')[0] ?? '');
    });
  });
}

/**
 * Posts a body of `size` bytes as a slow client does, in chunks, each written after the last one
 * left: the server answers while the client is still sending. Rejects with the socket's error
 * (`ECONNRESET`, `EPIPE`) when the server resets the connection, also after its answer: a client
 * that is still writing its body then fails although the answer came.
 */
function streamPost(
  url: string,
  type: string,
  size: number,
  head = '',
  tail = '',
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, {
      method: 'POST',
      headers: {
        'content-type': type,
        'content-length': String(head.length + size + tail.length),
      },
    });
    let failure: Error | undefined;
    let answer: { status: number; body: string } | undefined;
    req.on('error', (e) => {
      failure = e;
    });
    req.on('response', (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        answer = { status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') };
      });
    });
    req.on('close', () => {
      if (failure === undefined) {
        // No answer and no error: a status of 0 fails the test's check.
        resolve(answer ?? { status: 0, body: '' });
      } else {
        reject(failure);
      }
    });
    const chunk = Buffer.alloc(64 * 1024, 'x');
    let left = size;
    const next = (): void => {
      if (req.destroyed) {
        return;
      }
      if (left <= 0) {
        req.end(tail);
        return;
      }
      const part = left >= chunk.length ? chunk : chunk.subarray(0, left);
      left -= part.length;
      req.write(part, () => setTimeout(next, 1));
    };
    req.write(head, next);
  });
}
