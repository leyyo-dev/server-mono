import { NodeHttpProvider } from '@leyyo/server-node';
import { inputSuite } from '@leyyo/server-testing';

inputSuite((http) => NodeHttpProvider.create().http(http).attach());
