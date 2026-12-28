import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The Azure Functions server (`SERVER_AZURE_*`). */
@Config(FQN, {
  prefix: 'SERVER_AZURE',
  validate: (values) => {
    const ms = values['settleMs'];
    return (
      ms === undefined ||
      (typeof ms === 'number' && Number.isSafeInteger(ms) && ms >= 0 && ms <= 2_147_483_647)
    );
  },
})
export class AzureFunctionsConfig {
  /**
   * `SERVER_AZURE_SETTLE_MS`: how long a call waits, before Azure Functions gets its answer, for the work it
   * deferred (`asl.defer`, `backgroundWork.defer`): Azure Functions has no `waitUntil` and does not
   * track work left after the handler returned, so it may be cut off when the instance is recycled or
   * scaled in. 2 seconds by default; `0` waits for nothing; at most 2147483647.
   * `.functions({ settleMs })` of the setup wins over it.
   */
  @Field('leyyo.core.Integer')
  settleMs = 2_000;
}
