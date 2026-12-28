import { ErrorDef, ForbiddenError } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/**
 * The signature of a signed link (`@Signed`) does not hold: the path or the query was changed, the
 * signature was changed or cut, it was made by another application, or its key is unknown or
 * revoked. These are one class on purpose, as `ProtectedPayloadInvalidError` of `@leyyo/protect`
 * is: telling them apart would help an attacker. 403.
 */
@ErrorDef(FQN, {
  message: 'The signature of the link is wrong',
})
export class UrlSignatureInvalidError extends ForbiddenError {}
