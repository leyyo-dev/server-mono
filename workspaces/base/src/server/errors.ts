import {
  asl,
  BadRequestError,
  callLanguage,
  ContentTooLargeError,
  ErrorDef,
  errorTexts,
  NotFoundError,
  toErrorResult,
  UnprocessableContentError,
} from '@leyyo/core';
import { httpErrorFilters, type HttpErrorCase, type HttpErrorFilter } from './error-filters.ts';
import type { HttpReply, HttpRequest } from './provider.ts';

/** No route has the method and the path. */
@ErrorDef({
  message: 'No route for {{method}} {{path}}',
  fqn: 'leyyo.http.RouteNotFoundError',
})
export class RouteNotFoundError extends NotFoundError {}

/** The request body is larger than the server takes. */
@ErrorDef({
  message: 'The request body is larger than {{limitBytes}} bytes',
  group: 'validation',
  fqn: 'leyyo.http.BodyTooLargeError',
})
export class BodyTooLargeError extends ContentTooLargeError {}

/** The request body is not valid JSON (or not a readable form). */
@ErrorDef({
  message: 'The request body cannot be read',
  group: 'validation',
  fqn: 'leyyo.http.InvalidBodyError',
})
export class InvalidBodyError extends BadRequestError {}

/** The path of the request cannot be read: a malformed URL or percent-encoding. */
@ErrorDef({
  message: 'The request path cannot be read',
  group: 'validation',
  fqn: 'leyyo.http.InvalidPathError',
})
export class InvalidPathError extends BadRequestError {}

/** A multipart form has more parts (fields and files) than the server takes. */
@ErrorDef({
  message: 'The form has more than {{limit}} parts',
  group: 'validation',
  fqn: 'leyyo.http.TooManyPartsError',
})
export class TooManyPartsError extends ContentTooLargeError {}

/** An uploaded file is larger than its field takes. */
@ErrorDef({
  message: 'The file of {{field}} is larger than {{maxSizeBytes}} bytes',
  group: 'validation',
  fqn: 'leyyo.http.UploadTooLargeError',
})
export class UploadTooLargeError extends ContentTooLargeError {}

/** An uploaded file has a media type its field does not take. */
@ErrorDef({
  message: 'The file of {{field}} must be one of {{types}}',
  fqn: 'leyyo.http.UploadTypeError',
})
export class UploadTypeError extends UnprocessableContentError {}

/** Where an error is answered. */
export interface ErrorReplyOptions {
  /** The request of the route's call; a provider's own errors have none. */
  readonly request?: HttpRequest;
  /** The filters of the route and its controller, asked before the application's. */
  readonly filters?: readonly HttpErrorFilter[];
  /**
   * `false` answers the standard body without asking a filter: an error event of a stream whose
   * status and headers are gone already.
   */
  readonly isFiltered?: boolean;
}

/** A status text holds visible ASCII and spaces only; anything else is never written. */
const STATUS_TEXT = /^[\x20-\x7e]+$/;

/**
 * The reply of an error, for every error the server answers: the errors of a route's call and
 * those outside it (no route, a body too large or unreadable). The error filters are asked first
 * (`own`, then the application's, `httpErrorFilters`); without an answer from them it is the
 * standard one: the status of the error, its name as the status text (`404
 * leyyo.http.RouteNotFoundError`, written by HTTP/1.1 only), and the body `ErrorResponse` of
 * `@leyyo/core`, its message in the language of the running call, else the default one. Call it in
 * the call's context. Providers use it.
 */
export function errorReply(thrown: unknown, options: ErrorReplyOptions = {}): HttpReply {
  const result = toErrorResult(thrown, asl.correlationId);
  if (result.ok) {
    return { status: 500, headers: {}, body: result.body };
  }
  const standard = localizeErrorReply({
    status: result.status,
    headers: {},
    body: result.body,
    ...(STATUS_TEXT.test(result.body.name) ? { statusText: result.body.name } : {}),
  });
  if (options.isFiltered === false) {
    return standard;
  }
  const errorCase: HttpErrorCase = {
    error: result.error,
    standard,
    body: result.body,
    ...(options.request === undefined ? {} : { request: options.request }),
  };
  return httpErrorFilters.answer(errorCase, options.filters) ?? standard;
}
/**
 * An error reply with `Content-Language` when the process has error texts: the core wrote its
 * message, and its items', in the language of the call (`toErrorResult`). A hidden 5xx
 * (`InternalError`) has no text of the call and stays as it is.
 */
export function localizeErrorReply(reply: HttpReply): HttpReply {
  const name = (reply.body as { name?: unknown } | undefined)?.name;
  if (name === 'InternalError' || errorTexts.source === undefined) {
    return reply;
  }
  return { ...reply, headers: { ...reply.headers, 'Content-Language': callLanguage.locale } };
}
