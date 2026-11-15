import { createHash } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { DeveloperError, packageAssets, testResets } from '@leyyo/core';
import { errorReply } from './errors.ts';
import type { HttpReply } from './provider.ts';
import { replyFinisher } from './reply-finish.ts';
import { reservedPath } from './reserved-path.ts';
import { FileRangeError } from './errors/file-range.error.ts';

/** How a folder of static files is served (`httpStatic.serve`). */
export interface StaticOptions {
  /**
   * The folder below each asset folder the files come from: `public` by default, so
   * `src/assets/public/app.css` (`dist/assets/public` when built) answers `/static/app.css`.
   * The application's folder wins over the packages', like the templates of `@leyyo/template`.
   */
  readonly folder?: string;
  /** `Cache-Control` of a file; `public, max-age=300` (five minutes) by default. */
  readonly cacheControl?: string;
  /**
   * Names that carry a hash of their content (`app.3f2a9c.js`, `chunk-7KQ2ZC3M.js`): they never
   * change, so they get `public, max-age=31536000, immutable`. A pattern of the file name, the
   * default one when left out, or `false` for none.
   */
  readonly hashedNames?: RegExp | false;
}

/** The parts of a request a static file answers. */
export interface StaticRequest {
  readonly method: string;
  /** The full path, context path included, without the query; as it came (percent-encoded). */
  readonly path: string;
  /** Header names in lower case. */
  readonly headers: Readonly<Record<string, string>>;
}

/**
 * Static files of the application's pages (styles, images, scripts), served by Leyyo for every
 * provider (the function platforms too), never by a framework's own middleware.
 */
export interface HttpStatic {
  /**
   * Serves the files of a folder of the assets below `path` (below the context path):
   * `httpStatic.serve('/static')` answers `GET /static/app.css` with `dist/assets/public/app.css`.
   * Called once at startup, before the server takes calls. A route of a controller with the same
   * path wins; a file that is not there is 404 as an unknown route.
   * @throws {DeveloperError} `leyyo.http.static.invalid-path` for a path that is not lower-case
   * segments, `leyyo.http.static.invalid-folder` for a folder that leaves the assets,
   * `leyyo.http.static.duplicate-path` for a path served already, `leyyo.http.reserved-path` for a
   * path under `/leyyo/`.
   */
  serve(path: string, options?: StaticOptions): void;
  /**
   * The answer of a `GET` or `HEAD` request for a file of a served folder; `undefined` when the
   * request names none. Providers ask it for a request no route takes, and write the answer
   * through `finish`.
   */
  answer(request: StaticRequest, contextPath: string): Promise<HttpReply | undefined>;
  /** Forgets the served folders. Only for tests. */
  $testReset(): void;
}

/** A served folder. */
interface Mount {
  /** The path below the context path, without a trailing slash: `/static`. */
  readonly path: string;
  readonly folder: string;
  readonly cacheControl: string;
  readonly hashedNames: RegExp | false;
}

/** A file found in a layer. */
interface Found {
  readonly file: string;
  readonly sizeBytes: number;
  readonly modifiedMs: number;
}

const PATH = /^(\/[a-z0-9]+([-_.][a-z0-9]+)*)+$/;
const FOLDER = /^[a-z0-9]+([-_.][a-z0-9]+)*(\/[a-z0-9]+([-_.][a-z0-9]+)*)*$/;
const CACHE_CONTROL = 'public, max-age=300';
const IMMUTABLE = 'public, max-age=31536000, immutable';
/** A hash before the extension: hex of 6 or more, or 8 or more upper-case letters and digits. */
const HASHED = /[.-]([0-9a-f]{6,}|(?=[A-Z]*[0-9])[0-9A-Z]{8,})\.[a-z0-9]+$/;
/** How many entity tags are kept, by file, size and time. */
const TAGS_SIZE = 1000;
/**
 * The largest file whose entity tag is a hash of its bytes: 1 MiB. A larger file (a video, a
 * WebAssembly module) gets a tag of its size and time, as nginx gives, so its first request never
 * waits for the whole file to be read.
 */
const HASHED_TAG_MAX_BYTES = 1024 * 1024;

/** The media types of the files pages use; others are `application/octet-stream`. */
const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.pdf': 'application/pdf',
  '.wasm': 'application/wasm',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.zip': 'application/zip',
};

class HttpStaticImpl implements HttpStatic {
  private readonly _mounts: Mount[] = [];
  /**
   * Entity tags by `file:size:time`, so a file is hashed once until it changes; the hash in flight
   * is shared, so concurrent first requests of a file read it once.
   */
  private readonly _tags = new Map<string, Promise<string>>();

  serve(path: string, options: StaticOptions = {}): void {
    if (!PATH.test(path)) {
      throw new DeveloperError(
        'leyyo.http.static.invalid-path',
        `Static files are served below a path such as /static, not '${path}'`,
        {
          path,
          hint: 'The path is below the context path: lower-case segments, each starting with a slash, no trailing slash.',
          fix: "httpStatic.serve('/static'), or httpStatic.serve('/docs/assets').",
        },
      );
    }
    const folder = options.folder ?? 'public';
    if (!FOLDER.test(folder)) {
      throw new DeveloperError(
        'leyyo.http.static.invalid-folder',
        `Static files come from a folder of the assets such as public, not '${folder}'`,
        {
          folder,
          hint: 'The folder is below each asset folder (src/assets, dist/assets when built): lower-case segments joined with /, never absolute and never ..',
          fix: "httpStatic.serve('/static', { folder: 'public' }); put the files into src/assets/public.",
        },
      );
    }
    reservedPath.check(path, { method: 'GET', path }, 'httpStatic.serve');
    const taken = this._mounts.find(
      (m) => m.path === path || path.startsWith(`${m.path}/`) || m.path.startsWith(`${path}/`),
    );
    if (taken !== undefined) {
      throw new DeveloperError(
        'leyyo.http.static.duplicate-path',
        `Static files of ${path} overlap those of ${taken.path}`,
        {
          path,
          other: taken.path,
          hint: 'A path finds the files of one folder; a folder served inside another would hide some of its files.',
          fix: 'Serve each folder below a path of its own (/static, /docs-static), or serve the path once.',
        },
      );
    }
    this._mounts.push({
      path,
      folder,
      cacheControl: options.cacheControl ?? CACHE_CONTROL,
      hashedNames: options.hashedNames ?? HASHED,
    });
  }

  async answer(request: StaticRequest, contextPath: string): Promise<HttpReply | undefined> {
    if (this._mounts.length === 0 || (request.method !== 'GET' && request.method !== 'HEAD')) {
      return undefined;
    }
    const below = reservedPath.belowOf(contextPath, request.path);
    if (contextPath !== '' && below === request.path) {
      return undefined;
    }
    const mount = this._mounts.find((m) => below.startsWith(`${m.path}/`));
    const segments = mount === undefined ? undefined : this._segmentsOf(below, mount);
    if (mount === undefined || segments === undefined) {
      return undefined;
    }
    const found = await this._find(mount.folder, segments);
    if (found === undefined) {
      return undefined;
    }
    return this._reply(request, mount, found, await this._tagOf(found));
  }

  $testReset(): void {
    this._mounts.length = 0;
    this._tags.clear();
  }

  /**
   * The segments of the file below the served path, decoded; `undefined` for a path that could
   * leave the folder or name a hidden file: `..`, `.`, a segment starting with a dot, an empty
   * segment, a backslash, a NUL, an encoded slash.
   */
  private _segmentsOf(below: string, mount: Mount): readonly string[] | undefined {
    const segments: string[] = [];
    for (const raw of below.slice(mount.path.length + 1).split('/')) {
      let segment: string;
      try {
        segment = decodeURIComponent(raw);
      } catch {
        return undefined;
      }
      if (segment === '' || segment.startsWith('.') || /[/\\\0]/.test(segment)) {
        return undefined;
      }
      segments.push(segment);
    }
    return segments;
  }

  /**
   * The file in the layers, the application's first; a folder is never answered (no listing),
   * and a link that leads out of the served folder is not followed.
   */
  private async _find(folder: string, segments: readonly string[]): Promise<Found | undefined> {
    for (const layer of [...packageAssets.folders()].reverse()) {
      const root = path.join(layer.dir, folder);
      const file = path.join(root, ...segments);
      try {
        const [realRoot, realFile] = await Promise.all([fs.realpath(root), fs.realpath(file)]);
        if (!realFile.startsWith(`${realRoot}${path.sep}`)) {
          continue;
        }
        const stat = await fs.stat(realFile);
        if (stat.isFile()) {
          return { file: realFile, sizeBytes: stat.size, modifiedMs: stat.mtimeMs };
        }
      } catch {
        // Not in this layer.
      }
    }
    return undefined;
  }

  /**
   * The answer of a file: 200, 206 for a range, 304 when the client has it, 416 for a bad range.
   * The file (or its range) is read as it is written, never held in memory as a whole.
   */
  private _reply(request: StaticRequest, mount: Mount, found: Found, etag: string): HttpReply {
    const sizeBytes = found.sizeBytes;
    const name = path.basename(found.file);
    const contentType = TYPES[path.extname(name).toLowerCase()] ?? 'application/octet-stream';
    const isHashed = mount.hashedNames !== false && mount.hashedNames.test(name);
    const headers: Record<string, string> = {
      ETag: etag,
      'Cache-Control': isHashed ? IMMUTABLE : mount.cacheControl,
      'Last-Modified': new Date(found.modifiedMs).toUTCString(),
      'Accept-Ranges': 'bytes',
      'X-Content-Type-Options': 'nosniff',
    };
    if (replyFinisher.isFresh(request.headers['if-none-match'], etag)) {
      return { status: 304, headers, body: undefined };
    }
    const range = this._rangeOf(request.headers, etag, sizeBytes);
    if (range === 'unsatisfiable') {
      const refused = errorReply(
        new FileRangeError({
          range: request.headers['range'] ?? '',
          sizeBytes,
        }),
      );
      return {
        ...refused,
        headers: {
          ...refused.headers,
          'Content-Range': `bytes */${String(sizeBytes)}`,
          'Accept-Ranges': 'bytes',
        },
      };
    }
    const status = range === undefined ? 200 : 206;
    const start = range?.start ?? 0;
    const end = range?.end ?? sizeBytes - 1;
    if (range !== undefined) {
      headers['Content-Range'] =
        `bytes ${String(range.start)}-${String(range.end)}/${String(sizeBytes)}`;
    }
    headers['Content-Length'] = String(end - start + 1);
    if (request.method === 'HEAD' || end < start) {
      return { status, headers: { ...headers, 'Content-Type': contentType }, body: undefined };
    }
    return {
      status,
      headers,
      body: undefined,
      stream: {
        format: 'bytes',
        contentType,
        chunks: createReadStream(found.file, { start, end }),
      },
    };
  }

  /**
   * The range of `Range` (RFC 9110, one range of bytes); `undefined` for the whole file: no
   * `Range`, one that cannot be read or asks for several parts (the whole file answers them), or
   * an `If-Range` that names another version of the file.
   * @see RFC 9110
   */
  private _rangeOf(
    headers: Readonly<Record<string, string>>,
    etag: string,
    sizeBytes: number,
  ): { readonly start: number; readonly end: number } | 'unsatisfiable' | undefined {
    const given = headers['range'];
    const ifRange = headers['if-range'];
    if (given === undefined || (ifRange !== undefined && ifRange.trim() !== etag)) {
      return undefined;
    }
    const match = /^bytes=(\d*)-(\d*)$/.exec(given.trim());
    if (match === null || (match[1] === '' && match[2] === '')) {
      return undefined;
    }
    const [, first = '', last = ''] = match;
    if (first === '') {
      const suffix = Number(last);
      return suffix === 0 || sizeBytes === 0
        ? 'unsatisfiable'
        : { start: Math.max(0, sizeBytes - suffix), end: sizeBytes - 1 };
    }
    const start = Number(first);
    const end = last === '' ? sizeBytes - 1 : Math.min(Number(last), sizeBytes - 1);
    if (last !== '' && Number(last) < start) {
      return undefined;
    }
    return start >= sizeBytes ? 'unsatisfiable' : { start, end };
  }

  /**
   * The strong entity tag of a file: up to `HASHED_TAG_MAX_BYTES`, hashed once per version of it as
   * it is read, the same tag as `replyFinisher.tagOf` of its content; above it, its size and time.
   */
  private async _tagOf(found: Found): Promise<string> {
    const key = `${found.file}:${String(found.sizeBytes)}:${String(found.modifiedMs)}`;
    let tag = this._tags.get(key);
    if (tag === undefined) {
      if (found.sizeBytes > HASHED_TAG_MAX_BYTES) {
        const time = Math.trunc(found.modifiedMs).toString(16);
        return `"${found.sizeBytes.toString(16)}-${time}"`;
      }
      tag = this._hashOf(found.file);
      if (this._tags.size >= TAGS_SIZE) {
        this._tags.clear();
      }
      this._tags.set(key, tag);
      // A file that cannot be read is tried again by the next request.
      void tag.catch(() => {
        if (this._tags.get(key) === tag) {
          this._tags.delete(key);
        }
      });
    }
    return tag;
  }

  /** The SHA-1 of a file's bytes as an entity tag, read as a stream. */
  private async _hashOf(file: string): Promise<string> {
    const hash = createHash('sha1');
    for await (const chunk of createReadStream(file)) {
      hash.update(chunk as Buffer);
    }
    return `"${hash.digest('base64url').slice(0, 27)}"`;
  }
}

/**
 * Static files served by Leyyo for every provider: `httpStatic.serve('/static')` at startup
 * answers the files of `dist/assets/public`, in layers.
 */
export const httpStatic: HttpStatic = new HttpStaticImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.http-server.static', () => {
  httpStatic.$testReset();
});
