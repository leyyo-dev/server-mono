import {
  BadRequestError,
  type BaseError,
  callLanguage,
  ContentTooLargeError,
  ErrorDef,
  errorTexts,
  NotFoundError,
  toErrorResult,
  UnprocessableContentError,
} from '@leyyo/core';
import type { HttpReply } from './provider.ts';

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

/**
 * The reply of an error that happened before a handler ran (no route, a body too large or
 * unreadable): the same error body as the handlers' errors (`ErrorResponse` of `@leyyo/core`), its
 * message in the language of the running call, else the default one. Providers use it.
 */
export function errorReply(error: BaseError): HttpReply {
  const result = toErrorResult(error);
  if (result.ok) {
    return { status: 500, headers: {}, body: result.body };
  }
  return localizeErrorReply({ status: result.status, headers: {}, body: result.body });
}

/**
 * An error reply with `Content-Language` when the process has error texts: the core wrote its
 * message, and its items', in the language of the call (`toErrorResult`). 5xx replies hide their
 * message and stay as they are.
 */
export function localizeErrorReply(reply: HttpReply): HttpReply {
  if (reply.status >= 500 || errorTexts.source === undefined) {
    return reply;
  }
  return { ...reply, headers: { ...reply.headers, 'Content-Language': callLanguage.value } };
}
