import { asl, type BaseError, callLanguage, errorTexts, toErrorResult } from '@leyyo/core';
import { httpErrorFilters, type HttpErrorCase, type HttpErrorFilter } from './error-filters.ts';
import type { HttpReply, HttpRequest } from './provider.ts';
import { varyHeader } from './vary.ts';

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
  const standard = localizeErrorReply(
    {
      status: result.status,
      headers: {},
      body: result.body,
      ...(STATUS_TEXT.test(result.body.name) ? { statusText: result.body.name } : {}),
    },
    result.error,
  );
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
 * message, and its items', in the language of the call (`toErrorResult`); `Vary` names
 * `Accept-Language`, so a cache keeps an answer per language. With `error`, the header names the
 * language its message is really in (`errorTexts.languageOf`): `en`, the language of the messages
 * in code, when the call's language has no text of it. A hidden 5xx (`InternalError`) has no text
 * of the call and stays as it is.
 */
export function localizeErrorReply(reply: HttpReply, error?: BaseError): HttpReply {
  const name = (reply.body as { name?: unknown } | undefined)?.name;
  if (name === 'InternalError' || errorTexts.source === undefined) {
    return reply;
  }
  return {
    ...reply,
    headers: varyHeader.add(
      {
        ...reply.headers,
        'Content-Language':
          error === undefined ? callLanguage.locale : errorTexts.languageOf(error),
      },
      'Accept-Language',
    ),
  };
}
