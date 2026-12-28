import { ErrorDef, ForbiddenError } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/**
 * A signed link with an end (`signedRoutes.url(..., { ttlMs })`) was followed after it, with
 * `expiredAt` in its params; its signature itself held. 403, not 410: the resource the link names
 * still exists, only this link's permission ended, and a 410 would be cached by default (RFC 9110
 * 15.1). A class of its own, so a page can offer a new link ("the link expired, send it again").
 * @see RFC 9110 15.5.4
 */
@ErrorDef(FQN, {
  message: 'The link expired at {{expiredAt}}',
})
export class UrlSignatureExpiredError extends ForbiddenError {}
