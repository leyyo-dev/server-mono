import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The AWS Lambda server (`SERVER_AWS_*`). */
@Config(FQN, {
  prefix: 'SERVER_AWS',
  validate: (values) => {
    const ms = values['settleMs'];
    return (
      ms === undefined ||
      (typeof ms === 'number' && Number.isSafeInteger(ms) && ms >= 0 && ms <= 2_147_483_647)
    );
  },
})
export class AwsLambdaConfig {
  /**
   * `SERVER_AWS_SETTLE_MS`: how long a call waits, before Lambda gets its answer, for the work it
   * deferred (`asl.defer`, `backgroundWork.defer`): Lambda has no `waitUntil` and freezes the
   * environment once the handler returned, so that work would stop half done. Also capped by the
   * time the invocation has left. 2 seconds by default; `0` waits for nothing; at most 2147483647.
   * `.lambda({ settleMs })` of the setup wins over it.
   */
  @Field('leyyo.core.Integer')
  settleMs = 2_000;
}
