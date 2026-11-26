import { FastifyProvider } from '@leyyo/server-fastify';
import { serverSuite } from '@leyyo/server/testing/suite';

// `trustProxy` on: the peer must stay the socket's.
serverSuite(
  1,
  (http) => FastifyProvider.create().fastify({ trustProxy: true }).http(http).attach(),
  undefined,
  {
    nodeServer: (server) => (server as FastifyProvider).native.server,
  },
);
