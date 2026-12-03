import type { HttpServerProvider } from '@leyyo/server';
import { FetchProvider } from '@leyyo/server-fetch';
import { serverSuite } from '@leyyo/server-testing';

/** The address the platform tells for the suite's client. */
const PEER = '10.0.0.1';

/** The platform: the request as it is, the response as it is. */
const send = (server: HttpServerProvider, request: Request): Promise<Response> =>
  (server as FetchProvider).fetch(request);

serverSuite(
  1,
  (http) =>
    FetchProvider.create()
      .fetch({ peerOf: () => PEER })
      .http(http)
      .attach(),
  send,
  { peer: PEER, isStreamed: true },
);
