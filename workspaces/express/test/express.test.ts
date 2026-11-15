import { ExpressProvider } from '@leyyo/server-express';
import { serverSuite } from '@leyyo/server/testing';

serverSuite(1, (http) => ExpressProvider.create().http(http).attach(), undefined, {
  nodeServer: (server) => (server as ExpressProvider).server,
});
