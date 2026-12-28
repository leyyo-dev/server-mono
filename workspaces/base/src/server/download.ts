import { defineInterceptor, DeveloperError, type HandlerContext } from '@leyyo/core';
import { create as contentDisposition } from 'content-disposition';
import { HTTP_RESPONSE } from './server.ts';
import { FQN } from '../leyyo/namespace.ts';

/** How a file is sent: its name, its media type, and whether the browser shows it or saves it. */
export interface DownloadOptions {
  /** The name the browser saves it under; any characters (non-ASCII ones go as `filename*`). */
  readonly fileName: string;
  /** The media type: `application/pdf`; `application/octet-stream` when left out. */
  readonly contentType?: string;
  /** `inline`: the browser shows it (a PDF in a tab) instead of saving it. Off by default. */
  readonly isInline?: boolean;
}

/**
 * The options of `@Download`, each fixed or made from the handler's result (and its input), so a
 * name can come from what the method answers: `fileName: (r: Invoice) => \`invoice-${r.no}.pdf\``.
 */
export interface DownloadDecoratorOptions<R = never> {
  readonly fileName: string | ((result: R, input: unknown) => string);
  readonly contentType?: string | ((result: R, input: unknown) => string);
  readonly isInline?: boolean;
  /**
   * The bytes or the text to send, taken from the result; the result itself when left out (a
   * handler that answers a `Uint8Array`, a `Buffer` or a string). An async iterable of them (a
   * file read in chunks, a Node.js `Readable`, a web `ReadableStream`) is sent as it is read.
   */
  readonly content?: (
    result: R,
    input: unknown,
  ) => Uint8Array | string | AsyncIterable<Uint8Array | string>;
}

/** Sends a file from a handler of the HTTP server. */
export interface HttpDownload {
  /**
   * Makes the answer of `ctx` a file: `Content-Disposition` (`attachment` or `inline`, with the
   * name) and the media type. The handler answers the bytes (`Uint8Array`, `Buffer`) or the text,
   * whole or as an async iterable of chunks that is sent as it is read (a large file, a zip, an
   * export); its status and headers (`Content-Length`, `Content-Range`, `ETag`) go with it.
   * @see RFC 6266
   * @throws {DeveloperError} `leyyo.http.download.no-answer` outside an HTTP call,
   * `leyyo.http.download.no-file-name` for an empty name.
   */
  attach(ctx: HandlerContext, options: DownloadOptions): void;
}

class HttpDownloadImpl implements HttpDownload {
  attach(ctx: HandlerContext, options: DownloadOptions): void {
    const control = ctx.find(HTTP_RESPONSE);
    if (control === undefined) {
      throw new DeveloperError(
        'leyyo.http.download.no-answer',
        'A file is sent only in an HTTP call',
        {
          fileName: options.fileName,
          hint: 'httpDownload.attach sets the headers of the HTTP answer of ctx; a call that came another way (a job, a consumer, GraphQL) has none.',
          fix: 'Call it only in a handler of an HTTP route (@Get, @Post, ...), or use @Download({ fileName, contentType }) on the route method.',
        },
      );
    }
    if (options.fileName.trim() === '') {
      throw new DeveloperError(
        'leyyo.http.download.no-file-name',
        'A file to download needs a name',
        {
          hint: 'The name goes into Content-Disposition; the browser saves the file under it.',
          fix: "Give a non-empty fileName: httpDownload.attach(ctx, { fileName: 'report.csv', contentType: 'text/csv' }).",
        },
      );
    }
    control.setHeader(
      'Content-Disposition',
      contentDisposition(options.fileName, {
        type: options.isInline === true ? 'inline' : 'attachment',
      }),
    );
    control.setContentType(options.contentType ?? 'application/octet-stream');
  }
}

/** Sends a file from a handler: `httpDownload.attach(ctx, { fileName, contentType })`. */
export const httpDownload: HttpDownload = new HttpDownloadImpl();

const downloadDef = defineInterceptor<DownloadDecoratorOptions<unknown>>({
  fqn: FQN.of('Download'),
  contexts: ['http'],
  // `ANSWERS_RESULT_TAG` of @leyyo/core (written as its value, which an older core ignores): the
  // result is written as the file, never sent as it is, so the route needs no `@Output`. A file
  // belongs to its route: `pipeline.use` refuses it (`ROUTE_ONLY_TAG`, common-1752).
  tags: ['answers-result', 'route-only'],
});

downloadDef.setCallback(async (ctx, options, call) => {
  const result: unknown = await call();
  const input = ctx.input;
  const pick = <V>(value: V | ((r: unknown, i: unknown) => V) | undefined): V | undefined =>
    typeof value === 'function' ? (value as (r: unknown, i: unknown) => V)(result, input) : value;
  const fileName = pick(options.fileName);
  const contentType = pick(options.contentType);
  httpDownload.attach(ctx, {
    fileName: fileName ?? '',
    ...(contentType === undefined ? {} : { contentType }),
    ...(options.isInline === undefined ? {} : { isInline: options.isInline }),
  });
  return options.content === undefined ? result : options.content(result, input);
});

/**
 * Sends the route's answer as a file: `@Download({ fileName: 'report.csv', contentType:
 * 'text/csv' })`, or with a name made from the result: `@Download({ fileName: (r: Invoice) =>
 * \`invoice-${r.no}.pdf\`, content: (r: Invoice) => r.pdf, contentType: 'application/pdf' })`.
 */
export const Download = downloadDef.factory(<R>(options: DownloadDecoratorOptions<R>) =>
  downloadDef.decorate(options as DownloadDecoratorOptions<unknown>),
);
