import { ErrorDef, ForbiddenError } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/**
 * A link made for one use (`signedRoutes.url(..., { once: true })`) was followed again: it was
 * marked used by an earlier call, also when that call failed. 403, like an expired link, not 410:
 * the resource stays, only this link's permission ended, and a 410 would be cached by default. A
 * class of its own, so a page can offer a new link ("the link was used, send a new one").
 * @see RFC 9110 15.5.4
 */
@ErrorDef(FQN, {
  message: 'The link was used already',
})
export class UrlSignatureUsedError extends ForbiddenError {}
