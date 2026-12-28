import { randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import { copyFile, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import {
  type AnyClass,
  BaseError,
  builtin,
  config,
  logger,
  registry,
  testResets,
} from '@leyyo/core';
import type { HttpFile } from '@leyyo/common-http';
import { ServerConfig } from '../config/server.config.ts';
import type { HttpReply } from './provider.ts';
import type { HttpReplyStream } from './stream.ts';
import { FQN } from '../leyyo/namespace.ts';

/**
 * Where the files of a multipart form are kept while the call runs (server-375): `'memory'` (the
 * default), `'temp'` (a temp file each), or a spill threshold, `{ spillBytes }`: a file stays in
 * memory up to that size, then goes to a temp file (as Python's `SpooledTemporaryFile` and
 * formidable do). `.http({ uploadStorage })` sets it for the server, `@UploadStorage(...)` for a
 * controller or a route.
 */
export type UploadStorageMode = 'memory' | 'temp' | { readonly spillBytes: number };

/**
 * A file of a multipart request as a handler gets it, the same in memory and on disk: an
 * `HttpFile` (`stream()`, `arrayBuffer()`) with `path` when it is a temp file and `moveTo` to keep
 * it. A temp file is removed when the call ends unless it was moved. Declare the field as
 * `HttpFile` (`@Field('leyyo.http.HttpFile')`) and its type as `UploadedFile` to reach them.
 */
export interface UploadedFile extends HttpFile {
  /** The temp file (mode 0600, a random name, never the client's); `undefined` in memory. */
  readonly path?: string | undefined;
  /**
   * Keeps the file at `destination` after the call: a temp file is renamed (a copy across
   * devices), a file in memory is written (mode 0600); `path` is then `destination`. A file at
   * `destination` is replaced.
   */
  moveTo(destination: string): Promise<void>;
}

/** Where `readBody` keeps the files of a form: the storage and the folder of its temp files. */
export interface UploadPlacement {
  readonly storage: UploadStorageMode;
  /** The folder of the temp files (`HttpServerProvider.uploadTempDir`). */
  readonly dir: string;
}

/** The start of the name of every temp file of an upload: `leyyo-upload-<pid>-<random>`. */
export const UPLOAD_FILE_PREFIX = 'leyyo-upload-';

const log = logger.named(FQN.of('UploadFiles'));

/** How many chunks one `writev` takes (below the IOV_MAX of the platforms, 1024). */
const WRITEV_BATCH = 1024;

/**
 * A file of a form kept in memory, with `moveTo`. It keeps the chunks as they were read, not a
 * `File` made of them: a `File` copies every byte once more (the form held the file twice while
 * the call ran) and `moveTo` then wrote it through a web stream in small pieces; the chunks are
 * written with `writev` instead, about four times faster for a large file (server-561).
 */
class MemoryUpload implements UploadedFile {
  readonly size: number;
  /** When it was received, as `File.lastModified`. */
  readonly lastModified = Date.now();
  private _path: string | undefined;
  private readonly _chunks: readonly Uint8Array[];

  constructor(
    chunks: readonly Uint8Array[],
    readonly name: string,
    readonly type: string,
  ) {
    this._chunks = chunks;
    this.size = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  }

  get path(): string | undefined {
    return this._path;
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    return Promise.resolve(this._joined().buffer);
  }

  /** The whole content as bytes, as `File.bytes()`. */
  async bytes(): Promise<Uint8Array<ArrayBuffer>> {
    return Promise.resolve(this._joined());
  }

  /** The whole content as UTF-8 text, as `File.text()`. */
  async text(): Promise<string> {
    return Promise.resolve(new TextDecoder().decode(this._joined()));
  }

  stream(): ReadableStream<Uint8Array> {
    return Readable.toWeb(Readable.from(this._chunks)) as ReadableStream<Uint8Array>;
  }

  /** Writes the chunks as they are, a batch per `writev`, so the file is not copied once more. */
  async moveTo(destination: string): Promise<void> {
    const handle = await open(destination, 'w', 0o600);
    try {
      for (let at = 0; at < this._chunks.length; at += WRITEV_BATCH) {
        await handle.writev(this._chunks.slice(at, at + WRITEV_BATCH));
      }
    } finally {
      await handle.close();
    }
    this._path = destination;
  }

  /** The content in one new buffer of its own. */
  private _joined(): Uint8Array<ArrayBuffer> {
    const joined = new Uint8Array(this.size);
    let at = 0;
    for (const chunk of this._chunks) {
      joined.set(chunk, at);
      at += chunk.byteLength;
    }
    return joined;
  }
}

/** A file of a form in a temp file; removed when the call ends unless it was moved. */
class DiskUpload implements UploadedFile {
  private _path: string;
  private _isMoved = false;

  constructor(
    readonly name: string,
    readonly type: string,
    readonly size: number,
    path: string,
  ) {
    this._path = path;
  }

  get path(): string {
    return this._path;
  }

  /** Whether `moveTo` kept the file, so the end of the call leaves it. */
  get isMoved(): boolean {
    return this._isMoved;
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    const bytes = await readFile(this._path);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }

  stream(): ReadableStream<Uint8Array> {
    return Readable.toWeb(createReadStream(this._path)) as ReadableStream<Uint8Array>;
  }

  async moveTo(destination: string): Promise<void> {
    await uploadFiles.move(this._path, destination);
    this._path = destination;
    this._isMoved = true;
  }
}

/**
 * One file of a form being received in its storage: in memory, in a temp file, or in memory until
 * `spillBytes` and then in a temp file. `readBody` writes the chunks of a file through it.
 */
export class UploadSpool {
  private readonly _chunks: Uint8Array[] = [];
  private _size = 0;
  private _out: WriteStream | undefined;
  private _path: string | undefined;
  private _isDone = false;

  private readonly _placement: UploadPlacement | undefined;
  private readonly _name: string;
  private readonly _type: string;

  /**
   * A file of the form, kept as `placement` says (`undefined`: in memory).
   * @param placement - Where its bytes go.
   * @param name - The file name the client sent.
   * @param type - Its media type.
   */
  constructor(placement: UploadPlacement | undefined, name: string, type: string) {
    this._placement = placement;
    this._name = name;
    this._type = type;
  }

  /**
   * Keeps a chunk; `false` when the temp file wants no more until it drains (`onDrain`).
   */
  write(chunk: Uint8Array): boolean {
    this._size += chunk.length;
    if (this._out === undefined && this._shouldSpill()) {
      this._open();
    }
    if (this._out === undefined) {
      this._chunks.push(chunk);
      return true;
    }
    return this._out.write(chunk);
  }

  /** Calls `resume` once the temp file has written what it took (after `write` gave `false`). */
  onDrain(resume: () => void): void {
    this._out?.once('drain', resume);
  }

  /** The file once all its chunks were written. */
  async finish(): Promise<UploadedFile> {
    if (this._out === undefined && this._placement?.storage === 'temp') {
      // An empty file is a temp file too, so a `'temp'` route always finds `path`.
      this._open();
    }
    this._isDone = true;
    const out = this._out;
    if (out === undefined) {
      // The file takes the chunks over: the form holds the bytes once (server-527, server-561).
      return new MemoryUpload(this._chunks.splice(0), this._name, this._type);
    }
    out.end();
    await finished(out);
    return new DiskUpload(this._name, this._type, this._size, this._path ?? '');
  }

  /** Drops what was written: the read of the form failed. */
  async abort(): Promise<void> {
    this._isDone = true;
    this._chunks.length = 0;
    const out = this._out;
    if (out !== undefined) {
      out.destroy();
      await uploadFiles.remove(this._path ?? '');
    }
  }

  private _shouldSpill(): boolean {
    const storage = this._placement?.storage ?? 'memory';
    if (storage === 'memory' || this._isDone) {
      return false;
    }
    return storage === 'temp' || this._size > storage.spillBytes;
  }

  private _open(): void {
    const dir = this._placement?.dir ?? tmpdir();
    // A folder of SERVER_UPLOAD_TEMP_DIR not made yet (an emptyDir is); an existing one stays.
    mkdirSync(dir, { recursive: true });
    const path = uploadFiles.newPath(dir);
    const out = createWriteStream(path, { flags: 'wx', mode: 0o600 });
    // A failure shows in `finish` (`finished` rejects); without a listener it would end the process.
    out.on('error', () => undefined);
    this._out = out;
    this._path = path;
    for (const chunk of this._chunks) {
      out.write(chunk);
    }
    this._chunks.length = 0;
  }
}

/** The temp files of uploads: their names, their moves, their removal and the sweep at start. */
export interface UploadFiles {
  /**
   * The folder of the temp files: `SERVER_UPLOAD_TEMP_DIR`, else `os.tmpdir()`. On Kubernetes
   * mount an `emptyDir` there and count it in the pod's `ephemeral-storage` limit; on Lambda it
   * is `/tmp`.
   */
  readonly dir: string;
  /** A new path in `dir` for a temp file: the prefix, the process id and 18 random bytes. */
  newPath(dir: string): string;
  /** Moves a file: a rename, or a copy and a removal across devices. */
  move(path: string, destination: string): Promise<void>;
  /** Removes a file; a missing one is no error, another failure is logged. */
  remove(path: string): Promise<void>;
  /**
   * The files of a call in the storage of its route: a file in memory past the threshold goes to
   * a temp file, a plain `File` (a function platform's form, an injected one) becomes an
   * `UploadedFile`. The files of a form read on a port are in their storage already.
   */
  place(
    files: Readonly<Record<string, readonly HttpFile[]>>,
    placement: UploadPlacement,
  ): Promise<Readonly<Record<string, readonly HttpFile[]>>>;
  /** Removes the temp files of a call that were not moved (`UploadedFile.moveTo`). */
  release(files: Readonly<Record<string, readonly HttpFile[]>>): Promise<void>;
  /**
   * The reply of a call whose temp files are removed when it is sent: at once, or when its stream
   * ends, fails or is stopped.
   */
  releaseAfter(
    reply: HttpReply,
    files: Readonly<Record<string, readonly HttpFile[]>>,
  ): Promise<HttpReply>;
  /**
   * Removes the temp files a process left behind (a crash): those of a process that no longer
   * runs, and those of this process id from before it started (a restarted container). Once per
   * folder and process; the files of another process still running stay.
   * @returns How many were removed.
   */
  sweep(dir: string): Promise<number>;
  /**
   * The storage `@UploadStorage` gives a route: its own, else its controller's; `undefined`
   * without one (the server's `uploadStorage` then).
   */
  storageOf(cls: AnyClass, member: string): UploadStorageMode | undefined;
  /** Forgets the folders swept. Only for tests. */
  $testReset(): void;
}

class UploadFilesImpl implements UploadFiles {
  private readonly _swept = new Map<string, Promise<number>>();

  get dir(): string {
    const given = config.isLoaded ? config.get(ServerConfig).uploadTempDir : undefined;
    return given === undefined || given === '' ? tmpdir() : given;
  }

  newPath(dir: string): string {
    return join(
      dir,
      `${UPLOAD_FILE_PREFIX}${String(process.pid)}-${randomBytes(18).toString('base64url')}`,
    );
  }

  async move(path: string, destination: string): Promise<void> {
    try {
      await rename(path, destination);
    } catch (e) {
      if ((e as { code?: unknown }).code !== 'EXDEV') {
        throw BaseError.from(e, 'The uploaded file could not be moved');
      }
      await copyFile(path, destination);
      await rm(path, { force: true });
    }
  }

  async remove(path: string): Promise<void> {
    if (path === '') {
      return;
    }
    try {
      await rm(path, { force: true });
    } catch (e) {
      log.warn('a temp file of an upload could not be removed', { path, error: e });
    }
  }

  async place(
    files: Readonly<Record<string, readonly HttpFile[]>>,
    placement: UploadPlacement,
  ): Promise<Readonly<Record<string, readonly HttpFile[]>>> {
    const entries = Object.entries(files);
    if (entries.length === 0) {
      return files;
    }
    const placed: Record<string, readonly HttpFile[]> = {};
    for (const [field, list] of entries) {
      const own: HttpFile[] = [];
      try {
        for (const file of list) {
          own.push(await this._placeOne(file, placement));
        }
      } catch (e) {
        // The files placed so far go with the failed call.
        await this.release({ ...placed, [field]: own });
        throw e;
      }
      Object.defineProperty(placed, field, {
        value: own,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return placed;
  }

  async release(files: Readonly<Record<string, readonly HttpFile[]>>): Promise<void> {
    const removed: Promise<void>[] = [];
    for (const list of Object.values(files)) {
      for (const file of list) {
        if (file instanceof DiskUpload && !file.isMoved) {
          removed.push(this.remove(file.path));
        }
      }
    }
    await Promise.all(removed);
  }

  async releaseAfter(
    reply: HttpReply,
    files: Readonly<Record<string, readonly HttpFile[]>>,
  ): Promise<HttpReply> {
    if (!Object.values(files).some((list) => list.some((f) => f instanceof DiskUpload))) {
      return reply;
    }
    if (reply.stream === undefined) {
      await this.release(files);
      return reply;
    }
    return { ...reply, stream: this._releasing(reply.stream, () => this.release(files)) };
  }

  sweep(dir: string): Promise<number> {
    let swept = this._swept.get(dir);
    if (swept === undefined) {
      swept = this._sweep(dir).catch((e: unknown) => {
        log.warn('the temp files of uploads could not be swept', { dir, error: e });
        return 0;
      });
      this._swept.set(dir, swept);
    }
    return swept;
  }

  storageOf(cls: AnyClass, member: string): UploadStorageMode | undefined {
    const entries = registry.decoratorsOf(cls, { def: uploadStorageDef });
    const own =
      entries.find((e) => e.member === member) ?? entries.find((e) => e.member === undefined);
    return own?.options as UploadStorageMode | undefined;
  }

  $testReset(): void {
    this._swept.clear();
  }

  /** A file in the storage of `placement`. */
  private async _placeOne(file: HttpFile, placement: UploadPlacement): Promise<HttpFile> {
    if (file instanceof DiskUpload) {
      return file;
    }
    const { storage } = placement;
    const isDisk =
      storage === 'temp' || (typeof storage === 'object' && file.size > storage.spillBytes);
    if (!isDisk) {
      return file instanceof MemoryUpload
        ? file
        : new MemoryUpload([new Uint8Array(await file.arrayBuffer())], file.name, file.type);
    }
    await mkdir(placement.dir, { recursive: true });
    const path = this.newPath(placement.dir);
    try {
      await pipeline(
        Readable.fromWeb(file.stream() as Parameters<typeof Readable.fromWeb>[0]),
        createWriteStream(path, { flags: 'wx', mode: 0o600 }),
      );
    } catch (e) {
      await this.remove(path);
      throw BaseError.cast(e);
    }
    return new DiskUpload(file.name, file.type, file.size, path);
  }

  /** A stream that calls `release` once when it ends, fails or is stopped, also unstarted. */
  private _releasing(stream: HttpReplyStream, release: () => Promise<void>): HttpReplyStream {
    let isReleased = false;
    const once = async (): Promise<void> => {
      if (!isReleased) {
        isReleased = true;
        await release();
      }
    };
    let inner: AsyncIterator<string | Uint8Array> | undefined;
    const iterator: AsyncIterableIterator<string | Uint8Array> = {
      next: async () => {
        inner ??= stream.chunks[Symbol.asyncIterator]();
        try {
          const step = await inner.next();
          if (step.done === true) {
            await once();
          }
          return step;
        } catch (e) {
          await once();
          throw e;
        }
      },
      return: async () => {
        await once();
        await inner?.return?.();
        return { done: true, value: undefined };
      },
      [Symbol.asyncIterator]: () => iterator,
    };
    return {
      ...stream,
      chunks: iterator,
      stop: () => {
        stream.stop?.();
        void once();
      },
    };
  }

  private async _sweep(dir: string): Promise<number> {
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      // No folder yet: nothing was left.
      return 0;
    }
    const startedMs = Date.now() - process.uptime() * 1000;
    let removed = 0;
    for (const name of names) {
      if (!name.startsWith(UPLOAD_FILE_PREFIX)) {
        continue;
      }
      const pid = Number(name.slice(UPLOAD_FILE_PREFIX.length).split('-', 1)[0]);
      if (!Number.isSafeInteger(pid)) {
        continue;
      }
      const path = join(dir, name);
      const isOwn = pid === process.pid;
      if (isOwn ? (await stat(path)).mtimeMs >= startedMs : this._isRunning(pid)) {
        continue;
      }
      await this.remove(path);
      removed++;
    }
    if (removed > 0) {
      log.info('temp files of uploads left behind were removed', { dir, removed });
    }
    return removed;
  }

  /** Whether a process of that id runs (one of another user counts too). */
  private _isRunning(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return (e as { code?: unknown }).code === 'EPERM';
    }
  }
}

/** The temp files of uploads. */
export const uploadFiles: UploadFiles = new UploadFilesImpl();

const uploadStorageDef = builtin(FQN.of('UploadStorage'), () =>
  registry.define<UploadStorageMode, 'class' | 'method'>({
    fqn: FQN.of('UploadStorage'),
    targets: ['class', 'method'],
    contexts: ['http'],
    tags: ['http'],
  }),
);

/**
 * Where the files of the forms of a controller (on the class) or of a route (on the method) are
 * kept, over the server's `uploadStorage`: `@UploadStorage('temp')`, `@UploadStorage({
 * spillBytes: 1_048_576 })`. The route's wins over its controller's.
 */
export const UploadStorage = uploadStorageDef.factory((storage: UploadStorageMode) =>
  uploadStorageDef.decorate(storage),
);

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.http-server.upload-files', () => {
  uploadFiles.$testReset();
});
