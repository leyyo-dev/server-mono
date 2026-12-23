import { NodeHttpProvider } from '@leyyo/server-node';
import { platformSuite } from '@leyyo/server-testing';

platformSuite(9, (http) => NodeHttpProvider.create().http(http).attach());
