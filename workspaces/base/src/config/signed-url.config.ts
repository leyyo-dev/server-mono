import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The links of `signedRoutes` (`SERVER_SIGNED_URL_*`). */
@Config(FQN, { prefix: 'SERVER_SIGNED_URL' })
export class SignedUrlConfig {
  /**
   * `SERVER_SIGNED_URL_BASE_URL`: what is written before the path of a signed link, so the link is
   * absolute (an e-mail needs one): the scheme, the host and the prefix a gateway in front strips,
   * e.g. `https://api.velo.example`; never part of the signature. Without it the links are paths
   * (`/notification-api/newsletters/unsubscribe?...`). `baseUrl` of a call wins over it.
   */
  @Field('leyyo.core.Url | undefined')
  baseUrl: string | undefined;
}
