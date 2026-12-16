import { ElysiaNodeProvider } from '@leyyo/server-elysia/node';
import { serverSuite } from '@leyyo/server-testing';

// Listening on Node.js: the suite over the network, with the server's timeouts.
serverSuite(3, (http) => ElysiaNodeProvider.create().http(http).attach(), undefined, {
  nodeServer: (server) => (server as ElysiaNodeProvider).server,
});
