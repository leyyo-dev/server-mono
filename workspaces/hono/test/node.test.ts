import { HonoNodeProvider } from '@leyyo/server-hono/node';
import { serverSuite } from '@leyyo/server-testing';

// Listening on Node.js: the suite over the network, with the server's timeouts.
serverSuite(3, (http) => HonoNodeProvider.create().http(http).attach(), undefined, {
  nodeServer: (server) => (server as HonoNodeProvider).server,
});
