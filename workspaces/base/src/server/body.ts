import { Readable } from 'node:stream';
import busboy from 'busboy';
import type { BaseError } from '@leyyo/core';
import type { HttpFile } from '@leyyo/common-http';
import {
  BodyTooLargeError,
  InvalidBodyError,
  TooManyPartsError,
  UploadTooLargeError,
} from './errors.ts';

/** A request body as `HttpRequest` takes it: JSON (or form fields) and the files of a form. */
export interface ReadBody {
  readonly body: unknown;
  readonly files: Readonly<Record<string, readonly HttpFile[]>>;
}

/** Limits of `readBody`. */
export interface BodyLimits {
  /** The largest JSON (or other) body; also the fields of a multipart form together. */
  readonly bodyLimitBytes: number;
  /** The largest multipart form, all its files and fields together. */
  readonly uploadLimitBytes: number;
}

/** Where a body comes from: a stream (a Node request) or a whole buffer (a function event). */
export type BodySource = AsyncIterable<Uint8Array> | Uint8Array;

const NO_BODY: ReadBody = { body: undefined, files: {} };

function streamOf(source: BodySource): Readable {
  return source instanceof Uint8Array ? Readable.from([source]) : Readable.from(source);
}

/** The whole body as bytes, refusing more than `limitBytes`. */
async function readBytes(source: BodySource, limitBytes: number): Promise<Buffer> {
  if (source instanceof Uint8Array) {
    if (source.length > limitBytes) {
      throw new BodyTooLargeError({ limitBytes });
    }
    return Buffer.from(source);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of source) {
    size += chunk.length;
    if (size > limitBytes) {
      throw new BodyTooLargeError({ limitBytes });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Whether a media type is text: JSON, forms, XML, `text/*`, or none given. */
function isTextType(type: string): boolean {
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

/**
 * A multipart form: fields into the body (repeated ones as lists), files buffered into `File`s.
 * The fields together stay within `bodyLimitBytes`, fields and files together within
 * `uploadLimitBytes`, and the form has at most `MULTIPART_PARTS_LIMIT` parts. Once a limit is
 * passed, or the source fails (a client gone mid-upload), reading stops: the source is destroyed
 * and the read rejected at once, so an endless form is never drained.
 */
function readMultipart(
  source: BodySource,
  headers: Readonly<Record<string, string>>,
  limits: BodyLimits,
): Promise<ReadBody> {
  return new Promise((resolve, reject) => {
    const { bodyLimitBytes, uploadLimitBytes } = limits;
    const fields: Record<string, unknown> = {};
    const files: Record<string, HttpFile[]> = {};
    let total = 0;
    let fieldBytes = 0;
    let isDone = false;
    let parser: busboy.Busboy;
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
    const fail = (error: BaseError): void => {
      if (isDone) {
        return;
      }
      isDone = true;
      input.unpipe(parser);
      input.destroy();
      reject(error);
    };
    const tooLarge = (field: string): void => {
      fail(new UploadTooLargeError({ field, maxSizeBytes: uploadLimitBytes }));
    };
    const tooMany = (): void => {
      fail(new TooManyPartsError({ limit: MULTIPART_PARTS_LIMIT }));
    };
    parser.on('field', (name, value, info) => {
      const bytes = Buffer.byteLength(name) + Buffer.byteLength(value);
      fieldBytes += bytes;
      total += bytes;
      if (info.valueTruncated || fieldBytes > bodyLimitBytes) {
        fail(new BodyTooLargeError({ limitBytes: bodyLimitBytes }));
        return;
      }
      if (total > uploadLimitBytes) {
        fail(new BodyTooLargeError({ limitBytes: uploadLimitBytes }));
        return;
      }
      const known = fields[name];
      fields[name] =
        known === undefined
          ? value
          : [...(Array.isArray(known) ? (known as unknown[]) : [known]), value];
    });
    parser.on('file', (name, stream, info) => {
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > uploadLimitBytes) {
          tooLarge(name);
        } else {
          chunks.push(chunk);
        }
      });
      stream.on('limit', () => {
        tooLarge(name);
      });
      stream.on('end', () => {
        // A copy into a plain ArrayBuffer, as `File` takes.
        const content = new Uint8Array(Buffer.concat(chunks));
        (files[name] ??= []).push(
          new File([content], info.filename ?? name, { type: info.mimeType }),
        );
      });
    });
    parser.on('fieldsLimit', tooMany);
    parser.on('partsLimit', tooMany);
    parser.on('error', (e: unknown) => {
      fail(InvalidBodyError.from(e));
    });
    input.on('error', (e: unknown) => {
      fail(InvalidBodyError.from(e));
    });
    parser.on('close', () => {
      if (!isDone) {
        isDone = true;
        resolve({ body: fields, files });
      }
    });
    input.pipe(parser);
  });
}

/**
 * Reads a request body for providers without a body parser of their own: JSON within
 * `bodyLimitBytes` (400 when it is not JSON), url-encoded forms within `bodyLimitBytes` (like a
 * query: repeated fields as lists), multipart forms within `uploadLimitBytes` (their fields within
 * `bodyLimitBytes`, at most `MULTIPART_PARTS_LIMIT` parts), text bodies
 * (`text/*`, XML) as text and any other body (a file: `application/octet-stream`) as bytes.
 * Header names are lower case.
 * @throws {BodyTooLargeError} 413, {InvalidBodyError} 400, {UploadTooLargeError} 413,
 * {TooManyPartsError} 413.
 */
export async function readBody(
  source: BodySource,
  headers: Readonly<Record<string, string>>,
  limits: BodyLimits,
): Promise<ReadBody> {
  const type = headers['content-type'] ?? '';
  if (type.startsWith('multipart/form-data')) {
    return readMultipart(source, headers, limits);
  }
  const bytes = await readBytes(source, limits.bodyLimitBytes);
  if (bytes.length === 0) {
    return NO_BODY;
  }
  if (!isTextType(type)) {
    // A file sent as the body (`application/octet-stream`, `application/pdf`): bytes as they are.
    return { body: new Uint8Array(bytes), files: {} };
  }
  const text = bytes.toString('utf8');
  if (type.startsWith('application/x-www-form-urlencoded')) {
    return { body: parseForm(text), files: {} };
  }
  if (!type.includes('json')) {
    return { body: text, files: {} };
  }
  try {
    return { body: JSON.parse(text) as unknown, files: {} };
  } catch (e) {
    throw InvalidBodyError.from(e);
  }
}

/**
 * An `application/x-www-form-urlencoded` body as fields, like a query: a repeated field is a
 * list. Providers with a parser of their own (Fastify) use it too.
 */
export function parseForm(text: string): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of new URLSearchParams(text)) {
    const known = out[key];
    out[key] =
      known === undefined ? value : Array.isArray(known) ? [...known, value] : [known, value];
  }
  return out;
}
