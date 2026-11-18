import { ErrorDef, ForbiddenError } from '@leyyo/core';

/**
 * A route that only takes signed links (`@Signed`) was called without the `signature` query
 * parameter. 403, like a wrong signature: the signature is the call's credential.
 */
@ErrorDef({
  message: 'The link has no signature',
  fqn: 'leyyo.http.UrlSignatureMissingError',
})
export class UrlSignatureMissingError extends ForbiddenError {}
