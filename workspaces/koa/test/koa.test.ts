import { KoaProvider } from '@leyyo/server-koa';
import { serverSuite } from '@leyyo/server-testing';

// `proxy` on: the peer must stay the socket's.
serverSuite(1, (http) => KoaProvider.create().koa({ proxy: true }).http(http).attach(), undefined, {
  nodeServer: (server) => (server as KoaProvider).server,
});
