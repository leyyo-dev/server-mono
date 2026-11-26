import { ExpressProvider } from '@leyyo/server-express';
import { serverSuite } from '@leyyo/server/testing/suite';

// `trust proxy` on, as the GCP Functions Framework turns it on: the peer must stay the socket's.
serverSuite(
  1,
  (http) =>
    ExpressProvider.create()
      .express({ settings: { 'trust proxy': true } })
      .http(http)
      .attach(),
  undefined,
  { nodeServer: (server) => (server as ExpressProvider).server },
);
