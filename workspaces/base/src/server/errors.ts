import {
  BadRequestError,
  type BaseError,
  callLanguage,
  ContentTooLargeError,
  ErrorDef,
  errorTexts,
  MultipleError,
  NotFoundError,
  toErrorResult,
  UnprocessableContentError,
  type PublicError,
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
 * unreadable): the same public error body as the handlers' errors, its message in the default
 * language (`localizeErrorReply`). Providers use it.
 */
export function errorReply(error: BaseError): HttpReply {
  const result = toErrorResult(error);
  if (result.ok) {
    return { status: 500, headers: {}, body: result.body };
  }
  return localizeErrorReply({ status: result.status, headers: {}, body: result.body }, error);
}

/**
 * An error reply with its message, and the messages of its items, in the language of the running
 * call (`errorTexts.localize`) and `Content-Language` when the process has error texts. 5xx
 * replies hide their message and stay as they are.
 */
export function localizeErrorReply(reply: HttpReply, error: BaseError): HttpReply {
  if (reply.status >= 500 || typeof reply.body !== 'object' || reply.body === null) {
    return reply;
  }
  const body = { ...(reply.body as PublicError), ...localized(error, reply.body as PublicError) };
  return errorTexts.source === undefined
    ? { ...reply, body }
    : { ...reply, headers: { ...reply.headers, 'Content-Language': callLanguage.value }, body };
}

/** The message of `error` in the call's language, and its items' when the body lists them. */
function localized(error: BaseError, json: PublicError): Pick<PublicError, 'message' | 'items'> {
  const message = errorTexts.localize(error);
  if (!(error instanceof MultipleError) || json.items === undefined) {
    return { message };
  }
  const items = json.items.map((item, index) => {
    const inner = error.items[index];
    return inner === undefined ? item : { ...item, ...localized(inner, item) };
  });
  return { message, items };
}
