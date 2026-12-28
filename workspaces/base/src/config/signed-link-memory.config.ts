import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * The exception that lets a memory store of signed links run outside `development` and `test`
 * (`SERVER_SIGNED_LINK_MEMORY_*`).
 */
@Config(FQN, {
  prefix: 'SERVER_SIGNED_LINK_MEMORY',
  onDemand: true,
})
export class SignedLinkMemoryConfig {
  /**
   * `SERVER_SIGNED_LINK_MEMORY_REASON`: why a memory store of signed links is fine in this
   * environment (one pod, a demo). Its marks live in the process, so a restart or a second pod
   * would take a used link again; without a reason the routes of links made for one use are
   * closed outside `development` and `test`.
   */
  @Field('string | undefined')
  reason?: string;
}
