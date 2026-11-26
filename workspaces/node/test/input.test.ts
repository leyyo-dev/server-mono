import { NodeHttpProvider } from '@leyyo/server-node';
import { inputSuite } from '@leyyo/server/testing/suite';

inputSuite((http) => NodeHttpProvider.create().http(http).attach());
