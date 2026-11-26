import { FastifyProvider } from '@leyyo/server-fastify';
import { serverSuite } from '@leyyo/server/testing/suite';

serverSuite(1, (http) => FastifyProvider.create().http(http).attach(), undefined, {
  nodeServer: (server) => (server as FastifyProvider).native.server,
});
