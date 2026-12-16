import type { HttpServerProvider } from '@leyyo/server';
import { HonoProvider } from '@leyyo/server-hono';
import { serverSuite } from '@leyyo/server-testing';

/** The address the platform tells for the suite's client. */
const PEER = '10.0.0.2';

/** The platform: the request through the Hono application, the response as Hono answers it. */
const send = async (server: HttpServerProvider, request: Request): Promise<Response> =>
  (server as HonoProvider).native.fetch(request);

serverSuite(
  1,
  (http) =>
    HonoProvider.create()
      .hono({ peerOf: () => PEER })
      .http(http)
      .attach(),
  send,
  { peer: PEER, isStreamed: true },
);
