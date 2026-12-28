import { ErrorDef, ForbiddenError } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/**
 * A route that only takes signed links (`@Signed`) was called without the `signature` query
 * parameter. 403, like a wrong signature: the signature is the call's credential.
 */
@ErrorDef(FQN, {
  message: 'The link has no signature',
})
export class UrlSignatureMissingError extends ForbiddenError {}
