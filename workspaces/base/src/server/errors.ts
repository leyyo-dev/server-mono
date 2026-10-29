import { BaseError, ErrorDef, toErrorResult } from '@leyyo/core';
import type { HttpReply } from './provider.ts';

/** No route has the method and the path. */
@ErrorDef({
  code: 'leyyo.http.route-not-found',
  message: 'No route for {{method}} {{path}}',
  status: 404,
  fqn: 'leyyo.http.RouteNotFoundError',
})
export class RouteNotFoundError extends BaseError {}

/** The request body is larger than the server takes. */
@ErrorDef({
  code: 'leyyo.http.body-too-large',
  message: 'The request body is larger than {{limitBytes}} bytes',
  status: 413,
  group: 'validation',
  fqn: 'leyyo.http.BodyTooLargeError',
})
export class BodyTooLargeError extends BaseError {}

/** The request body is not valid JSON (or not a readable form). */
@ErrorDef({
  code: 'leyyo.http.invalid-body',
  message: 'The request body cannot be read',
  status: 400,
  group: 'validation',
  fqn: 'leyyo.http.InvalidBodyError',
})
export class InvalidBodyError extends BaseError {}

/** An uploaded file is larger than its field takes. */
@ErrorDef({
  code: 'leyyo.http.upload-too-large',
  message: 'The file of {{field}} is larger than {{maxSizeBytes}} bytes',
  status: 413,
  group: 'validation',
  fqn: 'leyyo.http.UploadTooLargeError',
})
export class UploadTooLargeError extends BaseError {}

/** An uploaded file has a media type its field does not take. */
@ErrorDef({
  code: 'leyyo.http.upload-type',
  message: 'The file of {{field}} must be one of {{types}}',
  status: 422,
  group: 'validation',
  fqn: 'leyyo.http.UploadTypeError',
})
export class UploadTypeError extends BaseError {}

/**
 * The reply of an error that happened before a handler ran (no route, a body too large or
 * unreadable): the same public error body as the handlers' errors. Providers use it.
 */
export function errorReply(error: BaseError): HttpReply {
  const result = toErrorResult(error);
  return { status: result.ok ? 500 : result.status, headers: {}, body: result.body };
}
