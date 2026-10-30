import {
  BadRequestError,
  type BaseError,
  ContentTooLargeError,
  ErrorDef,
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
 * unreadable): the same public error body as the handlers' errors. Providers use it.
 */
export function errorReply(error: BaseError): HttpReply {
  const result = toErrorResult(error);
  return { status: result.ok ? 500 : result.status, headers: {}, body: result.body };
}
