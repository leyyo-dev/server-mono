import {
  asl,
  type BaseError,
  callLanguage,
  errorHeaders,
  errorTexts,
  HIDDEN_ERROR_NAMES,
  toErrorResult,
} from '@leyyo/core';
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
   * The error ends a stream that is answering already (the `error` event of server-sent events):
   * the filters are asked as for any error (`HttpErrorCase.isStreamEvent`), but only the body of
   * their reply is sent; its status and headers are gone already (server-315).
   */
  readonly isStreamEvent?: boolean;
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
      // The headers the error asked its answer to carry (`WWW-Authenticate` of a 401, ...).
      headers: { ...errorHeaders.of(thrown) },
      body: result.body,
      ...(STATUS_TEXT.test(result.body.name) ? { statusText: result.body.name } : {}),
    },
    result.error,
  );
  const errorCase: HttpErrorCase = {
    error: result.error,
    standard,
    body: result.body,
    ...(options.request === undefined ? {} : { request: options.request }),
    ...(options.isStreamEvent === true ? { isStreamEvent: true } : {}),
  };
  const reply = httpErrorFilters.answer(errorCase, options.filters);
  return reply === undefined || options.isStreamEvent === true
    ? (reply ?? standard)
    : alignedStatus(reply, standard);
}

/**
 * A filter's reply whose body still says the standard status, with the status of the reply: a
 * filter that answers `{ ...standard, status: 423 }` keeps the standard body, written with 409 by
 * the core (`toErrorResult`), and `status` of the body must equal the HTTP status (server-371).
 * A body of the filter's own (text, problem JSON, an object with another `status`) stays as it is.
 */
function alignedStatus(reply: HttpReply, standard: HttpReply): HttpReply {
  const body = reply.body;
  if (
    reply.status === standard.status ||
    typeof body !== 'object' ||
    body === null ||
    body instanceof Uint8Array ||
    Array.isArray(body) ||
    (body as { status?: unknown }).status !== standard.status
  ) {
    return reply;
  }
  return { ...reply, body: { ...body, status: reply.status } };
}
/**
 * An error reply with `Content-Language` when the process has error texts: the core wrote its
 * message, and its items', in the language of the call (`toErrorResult`); `Vary` names
 * `Accept-Language`, so a cache keeps an answer per language. With `error`, the header names the
 * language its message is really in (`errorTexts.languageOf`): `en`, the language of the messages
 * in code, when the call's language has no text of it. A hidden 5xx (`HIDDEN_ERROR_NAMES`) has no text
 * of the call and stays as it is.
 */
export function localizeErrorReply(reply: HttpReply, error?: BaseError): HttpReply {
  const name = (reply.body as { name?: unknown } | undefined)?.name;
  if (
    (typeof name === 'string' && HIDDEN_ERROR_NAMES.has(name)) ||
    errorTexts.source === undefined
  ) {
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
