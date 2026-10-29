import { NodeHttpProvider } from '@leyyo/server-node';
import { serverSuite } from '@leyyo/server/testing';

serverSuite(1, (http) => NodeHttpProvider.create().http(http).attach());
