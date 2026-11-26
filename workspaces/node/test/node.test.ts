import { NodeHttpProvider } from '@leyyo/server-node';
import { serverSuite } from '@leyyo/server/testing/suite';

serverSuite(1, (http) => NodeHttpProvider.create().http(http).attach(), undefined, {
  nodeServer: (server) => (server as NodeHttpProvider).native,
});
