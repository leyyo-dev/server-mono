import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip, zstdCompress } from 'node:zlib';
import { replyPayload, type HttpReply, type HttpRequest } from './provider.ts';
import { varyHeader } from './vary.ts';

/** The encodings answers are compressed with, by `Accept-Encoding`. */
export type CompressionEncoding = 'br' | 'zstd' | 'gzip';

/** How answers are compressed (`HttpServerOptions.compression`). */
export interface CompressionOptions {
  /** Answers smaller than this go as they are; 1 KB by default. */
  readonly thresholdBytes?: number;
  /** The encodings offered, preferred first; `br`, `zstd`, `gzip` by default. */
  readonly encodings?: readonly CompressionEncoding[];
}

/** What the server does to an answer after the handler (`HttpServerOptions`). */
export interface ReplyFinishSettings {
  readonly compression: CompressionOptions | undefined;
  readonly isEtag: boolean;
  readonly isServerTiming: boolean;
}

const DEFAULT_ENCODINGS: readonly CompressionEncoding[] = ['br', 'zstd', 'gzip'];

// The async forms run on the thread pool, so a large answer never blocks the event loop.
const compressBrotli = promisify(brotliCompress);
const compressZstd = promisify(zstdCompress);
const compressGzip = promisify(gzip);
const DEFAULT_THRESHOLD = 1024;
/** Media types worth compressing; images, archives and the like are compressed already. */
const COMPRESSIBLE =
  /^(text\/|application\/(json|xml|javascript|x-ndjson|problem\+json)|image\/svg\+xml)/;

/** Server-Timing, ETag and compression of an answer, by the server's options. */
export interface ReplyFinisher {
  /**
   * The answer with what the settings ask for; a streamed answer goes as it is. Compression runs
   * off the event loop: only then is the answer a promise, so an answer without it adds no
   * `await` layer (server-532).
   */
  finish(
    reply: HttpReply,
    request: HttpRequest,
    settings: ReplyFinishSettings,
    durationMs: number,
  ): HttpReply | Promise<HttpReply>;
  /**
   * The entity tag of a body: a hash of its bytes, quoted (`"Xy3..."`); the `ETag` option writes
   * it weak (`W/"Xy3..."`), static files strong, as the same bytes always give the same tag.
   */
  tagOf(content: string | Uint8Array): string;
  /**
   * Whether `If-None-Match` names `etag` (or is `*`), by the weak comparison of RFC 9110: the
   * answer is then 304 without a body.
   * @see RFC 9110
   */
  isFresh(ifNoneMatch: string | undefined, etag: string): boolean;
}

class ReplyFinisherImpl implements ReplyFinisher {
  finish(
    reply: HttpReply,
    request: HttpRequest,
    settings: ReplyFinishSettings,
    durationMs: number,
  ): HttpReply | Promise<HttpReply> {
    if (reply.stream !== undefined) {
      return reply;
    }
    let answer = reply;
    if (settings.isServerTiming) {
      answer = this._withHeaders(answer, { 'Server-Timing': `app;dur=${durationMs.toFixed(1)}` });
    }
    if (settings.isEtag) {
      answer = this._etag(answer, request);
    }
    return settings.compression === undefined
      ? answer
      : this._compress(answer, request, settings.compression);
  }

  /**
   * A weak ETag of a successful GET; `If-None-Match` with it answers 304 without a body. An `ETag`
   * the handler set (any case) is kept as it is and only compared: a strong tag of a revision
   * (`"rev-7"`, the `If-Match` of leyyo/entity-mono) must not turn into a hash of the body.
   * @see RFC 9110 8.8.3
   * @see RFC 9110 13.1.2
   */
  private _etag(reply: HttpReply, request: HttpRequest): HttpReply {
    if (request.method !== 'GET' || reply.status !== 200) {
      return reply;
    }
    const own = Object.entries(reply.headers).find(([n]) => n.toLowerCase() === 'etag')?.[1];
    if (typeof own === 'string') {
      return this.isFresh(request.headers['if-none-match'], own)
        ? { status: 304, headers: reply.headers, body: undefined }
        : reply;
    }
    const payload = replyPayload(reply);
    if (payload === undefined) {
      return reply;
    }
    const etag = `W/${this.tagOf(payload.content)}`;
    if (this.isFresh(request.headers['if-none-match'], etag)) {
      return { status: 304, headers: { ...reply.headers, ETag: etag }, body: undefined };
    }
    return this._withHeaders(reply, { ETag: etag });
  }

  tagOf(content: string | Uint8Array): string {
    return `"${createHash('sha1').update(content).digest('base64url').slice(0, 27)}"`;
  }

  isFresh(ifNoneMatch: string | undefined, etag: string): boolean {
    if (ifNoneMatch === undefined) {
      return false;
    }
    const opaque = (tag: string): string => tag.trim().replace(/^W\//, '');
    return (
      ifNoneMatch.trim() === '*' || ifNoneMatch.split(',').some((m) => opaque(m) === opaque(etag))
    );
  }

  /** The body compressed with the first offered encoding the client accepts. */
  private async _compress(
    reply: HttpReply,
    request: HttpRequest,
    options: CompressionOptions,
  ): Promise<HttpReply> {
    const payload = replyPayload(reply);
    if (payload === undefined || !COMPRESSIBLE.test(payload.contentType)) {
      return reply;
    }
    const bytes =
      typeof payload.content === 'string' ? Buffer.from(payload.content, 'utf8') : payload.content;
    if (bytes.length < (options.thresholdBytes ?? DEFAULT_THRESHOLD)) {
      return reply;
    }
    const encoding = this._encodingOf(
      request.headers['accept-encoding'] ?? '',
      options.encodings ?? DEFAULT_ENCODINGS,
    );
    if (encoding === undefined) {
      return this._withVary(reply);
    }
    const compressed =
      encoding === 'br'
        ? await compressBrotli(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } })
        : encoding === 'zstd'
          ? await compressZstd(bytes)
          : await compressGzip(bytes);
    return {
      status: reply.status,
      headers: { ...this._withVary(reply).headers, 'Content-Encoding': encoding },
      body: new Uint8Array(compressed),
      contentType: payload.contentType,
    };
  }

  /** The first offered encoding the `Accept-Encoding` value takes (and does not refuse with q=0). */
  private _encodingOf(
    accept: string,
    offered: readonly CompressionEncoding[],
  ): CompressionEncoding | undefined {
    const taken = new Map<string, number>();
    for (const part of accept.toLowerCase().split(',')) {
      const [name = '', ...params] = part.trim().split(';');
      const q = params.find((p) => p.trim().startsWith('q='));
      taken.set(name.trim(), q === undefined ? 1 : Number(q.trim().slice(2)));
    }
    return offered.find((e) => (taken.get(e) ?? taken.get('*') ?? 0) > 0);
  }

  /** `Accept-Encoding` added to the `Vary` of the answer. */
  private _withVary(reply: HttpReply): HttpReply {
    return this._withHeaders(reply, {
      Vary: varyHeader.merge(reply.headers['Vary'], 'Accept-Encoding') ?? 'Accept-Encoding',
    });
  }

  private _withHeaders(reply: HttpReply, headers: Readonly<Record<string, string>>): HttpReply {
    return { ...reply, headers: { ...reply.headers, ...headers } };
  }
}

/** Finishes the answers of the HTTP server: `replyFinisher.finish(reply, request, settings, ms)`. */
export const replyFinisher: ReplyFinisher = new ReplyFinisherImpl();
