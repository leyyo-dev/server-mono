import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The Cloud Run functions server (`SERVER_GCP_*`). */
@Config(FQN, {
  prefix: 'SERVER_GCP',
  validate: (values) => {
    const ms = values['settleMs'];
    return (
      ms === undefined ||
      (typeof ms === 'number' && Number.isSafeInteger(ms) && ms >= 0 && ms <= 2_147_483_647)
    );
  },
})
export class GoogleFunctionsConfig {
  /**
   * `SERVER_GCP_SETTLE_MS`: how long a call waits, before the answer is written, for the work it
   * deferred (`asl.defer`, `backgroundWork.defer`): Cloud Run functions has no `waitUntil` and gives
   * no CPU to work left after the answer, so it would stop half done (or fail on its sockets).
   * 2 seconds by default; `0` waits for nothing; at most 2147483647.
   * `.functions({ settleMs })` of the setup wins over it.
   */
  @Field('leyyo.core.Integer')
  settleMs = 2_000;
}
