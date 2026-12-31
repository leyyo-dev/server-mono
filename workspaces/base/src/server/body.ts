import { Readable, type Transform } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { Busboy, BusboyConfig } from 'busboy';
import { BaseError, logger } from '@leyyo/core';
import type { HttpFile } from '@leyyo/common-http';
import { BodyTooLargeError } from './errors/body-too-large.error.ts';
import { InvalidBodyError } from './errors/invalid-body.error.ts';
import { TooManyFilesError } from './errors/too-many-files.error.ts';
import { UploadCountError } from './errors/upload-count.error.ts';
import { TooManyPartsError } from './errors/too-many-parts.error.ts';
import { UnexpectedUploadError } from './errors/unexpected-upload.error.ts';
import { UploadTooLargeError } from './errors/upload-too-large.error.ts';
import { jsonRootKeys } from './json-root-keys.ts';
import { LazyModule } from './lazy-module.ts';
import { type UploadedFile, type UploadPlacement, UploadSpool } from './upload-files.ts';
import { FQN } from '../leyyo/namespace.ts';

/** A request body as `HttpRequest` takes it: JSON (or form fields) and the files of a form. */
export interface ReadBody {
  readonly body: unknown;
  readonly files: Readonly<Record<string, readonly HttpFile[]>>;
  /**
   * The bytes of a body that is not a multipart form, as they came: what a signature of the body
   * covers (a webhook); `undefined` without a body and for a form.
   */
  readonly raw?: Uint8Array;
  /**
   * The body as it arrives, for a route that streams its body (`BodyLimits.isStreamed`): `body`
   * and `raw` are then unset (`HttpRequest.bodyStream`).
   */
  readonly stream?: AsyncIterable<Uint8Array>;
}

/** A file field a route declares (`@Upload`), as the form reader checks it while it reads. */
export interface UploadField {
  /** The field of the input DTO, for the error (`UploadTooLargeError`). */
  readonly field: string;
  /** The largest file the field takes; unset: any within `uploadLimitBytes`. */
  readonly maxSizeBytes?: number;
  /** The most files the field takes; unset: any within `MULTIPART_FILES_LIMIT`. */
  readonly maxCount?: number;
}

/** Below this a JSON body is parsed without asking for the key limit of its route (nvl-1018). */
const ROOT_SCAN_MIN_BYTES = 4096;

/** Limits of `readBody`. */
export interface BodyLimits {
  /** The largest JSON (or other) body; also the fields of a multipart form together. */
  readonly bodyLimitBytes: number;
  /** The largest multipart form, all its files and fields together. */
  readonly uploadLimitBytes: number;
  /**
   * Where the files of a multipart form are kept (server-375): in memory without it, else in
   * temp files as its `storage` says. The limits run on the stream either way.
   */
  readonly uploads?: UploadPlacement;
  /**
   * The file fields the route declares, by the name of the form field (server-490): a file of
   * another field is refused (`UnexpectedUploadError`) before any of it is kept, and a file past
   * its field's `maxSizeBytes` stops the read as it comes (`UploadTooLargeError`). Unset: a file
   * of any field is taken within `uploadLimitBytes` (a route a package adds, a lazy controller
   * not loaded yet).
   */
  readonly uploadFields?: ReadonlyMap<string, UploadField> | undefined;
  /**
   * Whether the route takes a body that is no form, no JSON and no text as a stream
   * (`@StreamBody`, file-234): it is handed on as it arrives, within `bodyLimitBytes`, never held
   * whole. Unset: every body is read whole.
   */
  readonly isStreamed?: boolean;
  /**
   * The most keys the root object of a JSON body may have before the route surely refuses it at
   * `$` (`INPUT_MAX_KEYS` and its fields of other sources; nvl-1018). A larger body is scanned
   * before it is parsed, and one past the limit is never parsed: the input gets a stand-in of the
   * same refusal (`jsonRootKeys`). Unset: every body is parsed (a route whose input is no type of
   * fields, a lazy controller not loaded yet, before the config is loaded). Read only for a JSON
   * body of more than 4 KiB.
   */
  readonly rootKeyLimit?: number | undefined;
  /**
   * Whether the platform already decompressed the body (the Functions Framework of GCP does, and
   * leaves `Content-Encoding` on the request): it is then read as it is. Unset: a `gzip`,
   * `deflate` or `br` body is decompressed here.
   */
  readonly isDecoded?: boolean;
}

/** Where a body comes from: a stream (a Node request) or a whole buffer (a function event). */
export type BodySource = AsyncIterable<Uint8Array> | Uint8Array;

const bodyLog = logger.named(FQN.of('RequestBody'));

const NO_BODY: ReadBody = { body: undefined, files: {} };

/** The source as a stream: a Node request is used as it is, so a linger keeps its socket. */
function streamOf(source: BodySource): Readable {
  if (source instanceof Readable) {
    return source;
  }
  return source instanceof Uint8Array ? Readable.from([source]) : Readable.from(source);
}

/**
 * The most bytes of a refused body (past its limit, or malformed) that are read and dropped
 * before the answer, 8 MiB. A request whose body is not read to its end has its socket destroyed
 * by Node: a client still sending gets a reset (`ECONNRESET`, `EPIPE`) and never sees the 413 or
 * 400. Past this the answer goes at once, and the rest of the body is still read and dropped for
 * `BODY_LINGER_MS` (a lingering close, server-489): a client that finishes writing gets the answer
 * on a connection it may use again, and one that keeps writing past it has its socket destroyed.
 */
export const BODY_DRAIN_LIMIT_BYTES = 8 * 1024 * 1024;

/**
 * How long the rest of a body past `BODY_DRAIN_LIMIT_BYTES` is still read and dropped after the
 * answer, 5 seconds; then the socket is destroyed. A close while the client still writes reaches
 * it as a reset before it reads the answer (vs-nestjs, nvl-t805).
 */
export const BODY_LINGER_MS = 5_000;

/**
 * Reads and drops the rest of a request whose answer goes now, for at most `BODY_LINGER_MS`, then
 * destroys it; a request that ends sooner keeps its connection. There is no byte bound: closing
 * while the client still writes resets it before it reads the answer, so a client that writes fast
 * would lose the 413 (vs-nestjs, 2026-12-11: 100 of 200 lost with an 8 MiB bound). The time bound
 * is the price of an answer the client always reads.
 */
function linger(request: Readable): void {
  const timer = setTimeout(() => {
    request.destroy();
  }, BODY_LINGER_MS);
  (timer as { unref?: () => void }).unref?.();
  const stop = (): void => {
    clearTimeout(timer);
  };
  request.once('end', stop);
  request.once('close', stop);
  request.resume();
}

/** The decompressors of the content encodings a body may come in, as `body-parser` takes them. */
const DECODERS: Readonly<Record<string, () => Transform>> = {
  gzip: createGunzip,
  'x-gzip': createGunzip,
  deflate: createInflate,
  br: createBrotliDecompress,
};

/**
 * The decompressor of a body's `Content-Encoding` (`gzip`, `deflate`, `br`); `undefined` for a
 * body that is not compressed, that the platform decompressed already, or whose encoding is
 * another one (several in a row too): that body is read as its bytes are.
 * @see RFC 9110 8.4
 */
function decoderOf(
  headers: Readonly<Record<string, string>>,
  limits: BodyLimits,
): Transform | undefined {
  if (limits.isDecoded === true) {
    return undefined;
  }
  const encoding = (headers['content-encoding'] ?? '').trim().toLowerCase();
  return Object.hasOwn(DECODERS, encoding) ? DECODERS[encoding]?.() : undefined;
}

/**
 * The bytes of a compressed body, decompressed as they are read (server-338): the limits of the
 * reader count these bytes, so a small body that unpacks into a large one is cut at the limit and
 * never held. Bytes that are not what the encoding says (broken or cut short) are the client's
 * mistake. When the reader stops early, the rest of a Node request is dropped as a refused body
 * is (`linger`), so the client reads the answer.
 * @throws {InvalidBodyError} 400.
 * @yields {Uint8Array} The pieces of the decompressed body, in order.
 */
async function* decodedBytes(source: BodySource, decoder: Transform): AsyncGenerator<Uint8Array> {
  const input = streamOf(source);
  let failure: unknown;
  const onError = (e: unknown): void => {
    failure = e;
    decoder.destroy(BaseError.cast(e));
  };
  input.once('error', onError);
  input.pipe(decoder);
  try {
    for await (const chunk of decoder) {
      yield chunk as Uint8Array;
    }
  } catch (e) {
    // The source's own failure (the client went) stays what it is.
    throw failure === undefined ? InvalidBodyError.from(e) : e;
  } finally {
    input.off('error', onError);
    input.unpipe(decoder);
    decoder.destroy();
    if (input !== source) {
      input.destroy();
    } else if (!input.readableEnded && !input.destroyed) {
      linger(input);
    }
  }
}

/**
 * The media type of a chunk of the tus protocol (`PATCH` of a resumable upload), whose bytes are
 * kept when its body is cut (`readBody`).
 */
const CUT_KEPT_MEDIA_TYPE = 'application/offset+octet-stream';

/**
 * The whole body as bytes, refusing more than `limitBytes`. A body past the limit is read to its
 * end and dropped (at most `BODY_DRAIN_LIMIT_BYTES` more), so the client gets the 413. With
 * `keepsCut`, a source that fails (the client went, the server cut a stalled request) gives the
 * bytes that arrived in full before it failed instead of failing.
 */
async function readBytes(
  source: BodySource,
  limitBytes: number,
  keepsCut = false,
): Promise<Buffer> {
  if (source instanceof Uint8Array) {
    if (source.length > limitBytes) {
      throw new BodyTooLargeError({ limitBytes });
    }
    return Buffer.from(source);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  let isOver = false;
  let isCut = false;
  // A Node request is read without destroying it when the loop is left: it lingers instead.
  const isRequest = source instanceof Readable;
  const chunksOf = isRequest ? source.iterator({ destroyOnReturn: false }) : source;
  try {
    for await (const chunk of chunksOf) {
      size += (chunk as Uint8Array).length;
      if (isOver) {
        // Past the drain limit: the answer goes now and the rest is dropped as it comes (a
        // source of another kind is destroyed, its client is no socket).
        if (size > limitBytes + BODY_DRAIN_LIMIT_BYTES) {
          isCut = true;
          break;
        }
      } else if (size > limitBytes) {
        isOver = true;
        chunks.length = 0;
      } else {
        chunks.push(chunk as Uint8Array);
      }
    }
  } catch (e) {
    if (!keepsCut || isOver) {
      throw e;
    }
    // A chunk event carries whole bytes: what arrived before the cut is kept (server-t553).
    bodyLog.debug('a cut body kept the bytes that arrived', { keptBytes: size });
  }
  if (isCut && isRequest) {
    // After the loop: leaving it pauses the request again, which a resume inside would not undo.
    linger(source);
  }
  if (isOver) {
    throw new BodyTooLargeError({ limitBytes });
  }
  return Buffer.concat(chunks);
}

/**
 * The bytes of a streamed body as they arrive (`BodyLimits.isStreamed`), within `limitBytes`:
 * past it `BodyTooLargeError`. A Node request is read without destroying it when the reader stops
 * early or the limit is passed, and its rest is drained as that of a refused body is: `node:http`
 * drops only a body nobody began to read, so one left half read would keep the connection busy, and
 * the client's next request on it and a close of the server would wait.
 * A client that goes or a request that is cut fails the stream where it stopped; the bytes before
 * it were handed on.
 * @throws {BodyTooLargeError} 413.
 * @yields {Uint8Array} The pieces of the body, in order.
 */
async function* streamBytes(source: BodySource, limitBytes: number): AsyncGenerator<Uint8Array> {
  if (source instanceof Uint8Array) {
    if (source.length > limitBytes) {
      throw new BodyTooLargeError({ limitBytes });
    }
    if (source.length > 0) {
      yield source;
    }
    return;
  }
  const isRequest = source instanceof Readable;
  const chunksOf = isRequest ? source.iterator({ destroyOnReturn: false }) : source;
  let size = 0;
  let isOver = false;
  let isLeftEarly = true;
  try {
    for await (const chunk of chunksOf) {
      const bytes = chunk as Uint8Array;
      size += bytes.length;
      if (size > limitBytes) {
        isOver = true;
        break;
      }
      yield bytes;
    }
    isLeftEarly = isOver;
  } catch (e) {
    // The request failed: nothing of it is left to read.
    isLeftEarly = false;
    throw e;
  } finally {
    if (isLeftEarly && isRequest) {
      // After the loop: leaving it pauses the request, which a resume inside would not undo.
      drain(source, true, () => undefined);
    }
  }
  if (isOver) {
    throw new BodyTooLargeError({ limitBytes });
  }
}

/**
 * Reads the rest of a refused body and drops it, then calls `done`: at most
 * `BODY_DRAIN_LIMIT_BYTES`, past which `done` is called at once and a Node request lingers
 * (`linger`); a source of another kind is destroyed then.
 */
function drain(input: Readable, isRequest: boolean, done: () => void): void {
  let isCalled = false;
  let drained = 0;
  const finish = (): void => {
    if (!isCalled) {
      isCalled = true;
      done();
    }
  };
  const onData = (chunk: Uint8Array): void => {
    drained += chunk.length;
    if (drained > BODY_DRAIN_LIMIT_BYTES) {
      input.off('data', onData);
      if (isRequest) {
        linger(input);
      } else {
        input.destroy();
      }
      finish();
    }
  };
  input.on('data', onData);
  input.once('end', finish);
  input.once('close', finish);
  input.resume();
}

/**
 * Whether a media type is text: JSON, forms, XML, `text/*`, or none given. gRPC and gRPC-Web
 * (`application/grpc-web+json` too) are framed bytes, never text.
 * @see gRPC-Web
 */
export function isTextType(type: string): boolean {
  if (type.startsWith('application/grpc')) {
    return false;
  }
  return (
    type === '' ||
    type.startsWith('text/') ||
    type.includes('json') ||
    type.includes('xml') ||
    type.startsWith('application/x-www-form-urlencoded')
  );
}

/** The most parts (fields and files) of a multipart form, and the most fields among them. */
export const MULTIPART_PARTS_LIMIT = 1000;

/** The most files of a multipart form (server-490), well below `MULTIPART_PARTS_LIMIT`. */
export const MULTIPART_FILES_LIMIT = 100;

const log = logger.named(FQN.of('MultipartForm'));

/**
 * Adds a value of a form field to `fields`; a repeated field becomes a list. The value is always
 * an own property, so a field named `__proto__`, `constructor` or `toString` never reaches (or
 * replaces) the prototype of the body.
 */
/**
 * The name of a part: busboy passes `undefined` for `name=""` despite its types, which would make
 * the byte count throw (a 500); an empty name is a field like any other, so a file under it is
 * refused as undeclared and a value under it is ignored by the input.
 */
function partName(name: string | undefined): string {
  return name ?? '';
}

function addField(fields: Record<string, unknown>, name: string, value: unknown): void {
  const known = Object.hasOwn(fields, name) ? fields[name] : undefined;
  Object.defineProperty(fields, name, {
    value:
      known === undefined
        ? value
        : [...(Array.isArray(known) ? (known as unknown[]) : [known]), value],
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * A multipart form being read, within its limits: its fields together within `bodyLimitBytes`,
 * its fields and files together within `uploadLimitBytes`. `readBody` and the providers with a
 * multipart parser of their own (Fastify) collect a form through it, so the limits are the same
 * everywhere.
 */
export class MultipartForm {
  /** The fields; a repeated field is a list. */
  readonly fields: Record<string, unknown> = {};
  /** The files, by field. */
  readonly files: Record<string, HttpFile[]> = {};
  private readonly _limits: BodyLimits;
  private _totalBytes = 0;
  private _fieldBytes = 0;
  private _fileCount = 0;
  /** The bytes of the file being read; the parts of a form come one after the other. */
  private _fileBytes = 0;
  /** The declared field of the file being read; `undefined` without declared fields. */
  private _fileField: UploadField | undefined;
  /** The files of each form field so far, for `UploadField.maxCount`. */
  private readonly _fieldCounts = new Map<string, number>();

  /** A form read within `limits`. */
  constructor(limits: BodyLimits) {
    this._limits = limits;
  }

  /** The form as `HttpRequest` takes it. */
  get read(): ReadBody {
    return { body: this.fields, files: this.files };
  }

  /**
   * Adds a field, counted by its name and `text` (the value as it came).
   * @param name - The name of the field.
   * @param value - The value; a parser may give it parsed (a JSON field).
   * @param text - The value as it came, for the limits.
   * @param isTruncated - Whether the parser cut the value at its own limit.
   * @throws {BodyTooLargeError} 413 past `bodyLimitBytes` or `uploadLimitBytes`.
   */
  addField(name: string, value: unknown, text: string, isTruncated = false): void {
    const { bodyLimitBytes, uploadLimitBytes } = this._limits;
    const bytes = Buffer.byteLength(name) + Buffer.byteLength(text);
    this._fieldBytes += bytes;
    this._totalBytes += bytes;
    if (isTruncated || this._fieldBytes > bodyLimitBytes) {
      throw new BodyTooLargeError({ limitBytes: bodyLimitBytes });
    }
    if (this._totalBytes > uploadLimitBytes) {
      throw new BodyTooLargeError({ limitBytes: uploadLimitBytes });
    }
    addField(this.fields, name, value);
  }

  /**
   * Starts a file of the form, before any of it is kept: counts it and checks its field against
   * the route's file fields (`BodyLimits.uploadFields`). A file of a field the route does not
   * declare is logged (debug) and refused.
   * @param field - The name of its form field.
   * @throws {TooManyFilesError} 413 past `MULTIPART_FILES_LIMIT` files.
   * @throws {UnexpectedUploadError} 400 for a field the route does not declare.
   * @throws {UploadCountError} 413 past the field's `maxCount`.
   */
  startFile(field: string): void {
    this._fileCount += 1;
    if (this._fileCount > MULTIPART_FILES_LIMIT) {
      throw new TooManyFilesError({ limit: MULTIPART_FILES_LIMIT });
    }
    const declared = this._limits.uploadFields;
    this._fileBytes = 0;
    this._fileField = declared === undefined ? undefined : this._declaredOf(declared, field);
    const maxCount = this._fileField?.maxCount;
    if (this._fileField !== undefined && maxCount !== undefined) {
      const count = (this._fieldCounts.get(field) ?? 0) + 1;
      this._fieldCounts.set(field, count);
      if (count > maxCount) {
        throw new UploadCountError({ field: this._fileField.field, maxCount });
      }
    }
  }

  /**
   * Counts a chunk of the file being read (`startFile`), before it is kept.
   * @param field - The field of the file, for the error.
   * @param bytes - The size of the chunk.
   * @throws {UploadTooLargeError} 413 past the field's `maxSizeBytes` or `uploadLimitBytes`.
   */
  countFile(field: string, bytes: number): void {
    this._totalBytes += bytes;
    this._fileBytes += bytes;
    const maxSizeBytes = this._fileField?.maxSizeBytes;
    if (this._fileField !== undefined && maxSizeBytes !== undefined) {
      if (this._fileBytes > maxSizeBytes) {
        throw new UploadTooLargeError({ field: this._fileField.field, maxSizeBytes });
      }
    }
    if (this._totalBytes > this._limits.uploadLimitBytes) {
      throw new UploadTooLargeError({ field, maxSizeBytes: this._limits.uploadLimitBytes });
    }
  }

  /**
   * The error of the file being read past the parser's own limit of a file (`uploadLimitBytes`):
   * with the limit of its field when that is the smaller one, as `countFile` would have thrown.
   */
  tooLarge(field: string): UploadTooLargeError {
    const { uploadLimitBytes } = this._limits;
    const own = this._fileField;
    if (own?.maxSizeBytes !== undefined && own.maxSizeBytes < uploadLimitBytes) {
      return new UploadTooLargeError({ field: own.field, maxSizeBytes: own.maxSizeBytes });
    }
    return new UploadTooLargeError({ field, maxSizeBytes: uploadLimitBytes });
  }

  /**
   * Adds a file read in full; always under an own property, so a field named `__proto__`,
   * `constructor` or `toString` is a field like any other.
   */
  addFile(field: string, file: HttpFile): void {
    const known = Object.hasOwn(this.files, field) ? this.files[field] : undefined;
    if (known !== undefined) {
      known.push(file);
      return;
    }
    Object.defineProperty(this.files, field, {
      value: [file],
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  /** The declared field of a file; refuses one the route does not declare. */
  private _declaredOf(declared: ReadonlyMap<string, UploadField>, field: string): UploadField {
    // A `Map` has no prototype to reach: `__proto__` is a name like any other.
    const found = declared.get(field);
    if (found === undefined) {
      log.debug('a file in a field the route does not declare is refused', {
        field,
        declared: [...declared.keys()],
      });
      throw new UnexpectedUploadError({ field });
    }
    return found;
  }
}

/** The factory `busboy` exports. */
type BusboyFactory = (config: BusboyConfig) => Busboy;

/**
 * `busboy` (with `streamsearch`), loaded at the first multipart form, or at the start of a server
 * with a route that takes uploads (`preloadMultipart`), so an application without forms never
 * loads it.
 */
const busboyModule = new LazyModule(() => import('busboy'));

/** Starts loading the multipart parser without waiting: a route of the server takes uploads. */
export function preloadMultipart(): void {
  busboyModule.preload();
}

/**
 * A multipart form: fields into the body (repeated ones as lists), files buffered into `File`s.
 * The fields together stay within `bodyLimitBytes`, fields and files together within
 * `uploadLimitBytes`, and the form has at most `MULTIPART_PARTS_LIMIT` parts and
 * `MULTIPART_FILES_LIMIT` files. With the route's file fields (`uploadFields`), a file of another
 * field is refused before any of it is kept, and a file stops the read once it passes its
 * field's `maxSizeBytes`. Once a limit is
 * passed or the form is malformed, parsing stops and the rest of the body is read and dropped (at
 * most `BODY_DRAIN_LIMIT_BYTES`, then the source is destroyed) before the read is rejected, so
 * the client gets the 413 or 400 instead of a reset. A source that fails (a client gone
 * mid-upload) is destroyed and the read rejected at once.
 */
function readMultipart(
  busboy: BusboyFactory,
  source: BodySource,
  headers: Readonly<Record<string, string>>,
  limits: BodyLimits,
): Promise<ReadBody> {
  return new Promise((resolve, reject) => {
    const { bodyLimitBytes, uploadLimitBytes } = limits;
    const form = new MultipartForm(limits);
    let isDone = false;
    let parser: Busboy;
    try {
      parser = busboy({
        headers,
        limits: {
          fileSize: uploadLimitBytes,
          fieldSize: bodyLimitBytes,
          fields: MULTIPART_PARTS_LIMIT,
          parts: MULTIPART_PARTS_LIMIT,
        },
      });
    } catch (e) {
      reject(InvalidBodyError.from(e));
      return;
    }
    const input = streamOf(source);
    // The files in the order they came, each written to its storage as it is read.
    const spools: { readonly field: string; readonly spool: UploadSpool }[] = [];
    const finishing: { readonly field: string; readonly file: Promise<UploadedFile> }[] = [];
    const fail = (error: BaseError, isSourceFailed = false): void => {
      if (isDone) {
        return;
      }
      isDone = true;
      // What was written goes: a refused form leaves no temp file behind.
      void Promise.allSettled(finishing.map((f) => f.file)).then(() =>
        Promise.all(spools.map(({ spool }) => spool.abort())),
      );
      input.unpipe(parser);
      if (isSourceFailed || source instanceof Uint8Array) {
        input.destroy();
        reject(error);
        return;
      }
      drain(input, source instanceof Readable, () => {
        reject(error);
      });
    };
    const tooMany = (): void => {
      fail(new TooManyPartsError({ limit: MULTIPART_PARTS_LIMIT }));
    };
    parser.on('field', (name, value, info) => {
      try {
        form.addField(partName(name), value, value, info.valueTruncated);
      } catch (e) {
        fail(BaseError.cast(e));
      }
    });
    parser.on('file', (part, stream, info) => {
      const name = partName(part);
      if (isDone) {
        stream.resume();
        return;
      }
      try {
        form.startFile(name);
      } catch (e) {
        // Refused before any of it is kept: no spool, nothing written.
        stream.resume();
        fail(BaseError.cast(e));
        return;
      }
      // A name the client left empty or made only of dots (`..`, which busboy's basename turns
      // into '') is no file name: the field's name stands in, so `moveTo(join(dir, file.name))`
      // never lands on a folder (nvl-t811).
      const given = info.filename ?? '';
      const spool = new UploadSpool(
        limits.uploads,
        /^\.*$/.test(given) ? name : given,
        info.mimeType,
      );
      spools.push({ field: name, spool });
      stream.on('data', (chunk: Buffer) => {
        if (isDone) {
          return;
        }
        let isWritten: boolean;
        try {
          form.countFile(name, chunk.length);
          isWritten = spool.write(chunk);
        } catch (e) {
          fail(BaseError.cast(e));
          return;
        }
        if (!isWritten) {
          // The temp file is behind: the form waits for it, so memory never fills.
          stream.pause();
          spool.onDrain(() => stream.resume());
        }
      });
      stream.on('limit', () => {
        fail(form.tooLarge(name));
      });
      // A form that ends inside the file ("Unexpected end of form"): busboy destroys the file's
      // stream with the error; without a listener it would end the process.
      stream.on('error', (e: unknown) => {
        fail(InvalidBodyError.from(e));
      });
      stream.on('end', () => {
        if (!isDone) {
          finishing.push({ field: name, file: spool.finish() });
        }
      });
    });
    parser.on('fieldsLimit', tooMany);
    parser.on('partsLimit', tooMany);
    parser.on('error', (e: unknown) => {
      fail(InvalidBodyError.from(e));
    });
    input.on('error', (e: unknown) => {
      fail(InvalidBodyError.from(e), true);
    });
    parser.on('close', () => {
      if (isDone) {
        return;
      }
      Promise.all(finishing.map((f) => f.file)).then(
        (files) => {
          if (isDone) {
            return;
          }
          try {
            files.forEach((file, index) => {
              form.addFile(finishing[index]?.field ?? '', file);
            });
          } catch (e) {
            // Thrown here it would be an unhandled rejection, which ends the process.
            fail(BaseError.cast(e), true);
            return;
          }
          isDone = true;
          resolve(form.read);
        },
        (e: unknown) => {
          fail(BaseError.cast(e), true);
        },
      );
    });
    input.pipe(parser);
  });
}

/**
 * Reads a request body for providers without a body parser of their own: JSON within
 * `bodyLimitBytes` (400 when it is not JSON), url-encoded forms within `bodyLimitBytes` (like a
 * query: repeated fields as lists), multipart forms within `uploadLimitBytes` (their fields within
 * `bodyLimitBytes`, at most `MULTIPART_PARTS_LIMIT` parts and `MULTIPART_FILES_LIMIT` files, only
 * the files of `uploadFields` when given, each within its `maxSizeBytes`), text bodies
 * (`text/*`, XML) as text and any other body (a file: `application/octet-stream`, gRPC and
 * gRPC-Web) as bytes. A chunk of the tus protocol (`application/offset+octet-stream`) whose body
 * is cut (the client went, a stalled request was cut) is read as the bytes that arrived before the
 * cut, so its route keeps them and the client resumes after them (server-t553, server-t554); any
 * other cut body fails. A route that takes no files passes `bodyLimitBytes` as `uploadLimitBytes`
 * (`HttpServerProvider.bodyLimitsOf`). A body that is no form and comes compressed
 * (`Content-Encoding: gzip`, `deflate` or `br`) is decompressed first, within the same limits,
 * which count the decompressed bytes; `raw` is then the decompressed body. Another encoding is
 * read as its bytes are (server-338).
 * Header names are lower case.
 * @throws {BodyTooLargeError} 413, {InvalidBodyError} 400, {UploadTooLargeError} 413,
 * {TooManyPartsError} 413, {TooManyFilesError} 413, {UnexpectedUploadError} 400.
 */
export async function readBody(
  source: BodySource,
  headers: Readonly<Record<string, string>>,
  limits: BodyLimits,
): Promise<ReadBody> {
  const type = (headers['content-type'] ?? '').toLowerCase();
  if (type.startsWith('multipart/form-data')) {
    const { default: busboy } = busboyModule.loaded ?? (await busboyModule.load());
    return readMultipart(busboy, source, headers, limits);
  }
  if (isWithoutBody(source, headers)) {
    return NO_BODY;
  }
  const decoder = decoderOf(headers, limits);
  const input = decoder === undefined ? source : decodedBytes(source, decoder);
  if (limits.isStreamed === true && !isTextType(type)) {
    return { body: undefined, files: {}, stream: streamBytes(input, limits.bodyLimitBytes) };
  }
  // The bytes of a cut tus chunk are kept, as tus servers do: the client resumes after them.
  const bytes = await readBytes(
    input,
    limits.bodyLimitBytes,
    decoder === undefined && type.startsWith(CUT_KEPT_MEDIA_TYPE),
  );
  if (bytes.length === 0) {
    return NO_BODY;
  }
  // The bytes read are kept as they are (no copy): a check of a signature needs them unchanged.
  const raw = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!isTextType(type)) {
    // A file sent as the body (`application/octet-stream`, `application/pdf`, a tus chunk): bytes
    // as they are, the same bytes as `raw`, never a second copy (8 MiB per tus chunk; vs-nestjs,
    // 2026-12-10). A signature is checked before the handler runs, so the handler may still change
    // its copy only after that check.
    return { body: raw, files: {}, raw };
  }
  const text = bytes.toString('utf8');
  if (type.startsWith('application/x-www-form-urlencoded')) {
    return { body: parseForm(text), files: {}, raw };
  }
  if (!type.includes('json')) {
    return { body: text, files: {}, raw };
  }
  if (bytes.length > ROOT_SCAN_MIN_BYTES) {
    const limit = limits.rootKeyLimit;
    if (limit !== undefined && bytes.length > limit * jsonRootKeys.bytesPerKey) {
      const standIn = jsonRootKeys.standInOf(raw, limit);
      if (standIn !== undefined) {
        return { body: standIn, files: {}, raw };
      }
    }
  }
  try {
    return { body: JSON.parse(text) as unknown, files: {}, raw };
  } catch (e) {
    throw InvalidBodyError.from(e);
  }
}

/**
 * Whether a request of `node:http` (an `IncomingMessage`, which has `httpVersion`) has no body: an
 * HTTP/1.1 request has one only with `Content-Length` (not 0) or `Transfer-Encoding` (RFC 9112
 * 6.3), and Node's parser holds to it. A GET is then not read through an async iterator at all
 * (server-532). Other sources (a function platform's stream, a fetch body) are read as they are.
 */
function isWithoutBody(source: BodySource, headers: Readonly<Record<string, string>>): boolean {
  if (typeof (source as { readonly httpVersion?: unknown }).httpVersion !== 'string') {
    return false;
  }
  const length = headers['content-length'];
  return headers['transfer-encoding'] === undefined && (length === undefined || length === '0');
}

/**
 * An `application/x-www-form-urlencoded` body as fields, like a query: a repeated field is a
 * list; every field is an own property (`__proto__` too). Providers with a parser of their own
 * (Fastify) use it too.
 */
export function parseForm(text: string): Record<string, string | string[]> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of new URLSearchParams(text)) {
    addField(out, key, value);
  }
  return out as Record<string, string | string[]>;
}
