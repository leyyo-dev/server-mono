import type { HttpServerProvider } from '@leyyo/server';
import { ElysiaProvider } from '@leyyo/server-elysia';
import { serverSuite } from '@leyyo/server-testing';

/** The address the platform tells for the suite's client. */
const PEER = '10.0.0.3';

/** The platform: the request through the Elysia application, the response as Elysia answers it. */
const send = (server: HttpServerProvider, request: Request): Promise<Response> =>
  (server as ElysiaProvider).native.handle(request);

serverSuite(
  1,
  (http) =>
    ElysiaProvider.create()
      .elysia({ peerOf: () => PEER })
      .http(http)
      .attach(),
  send,
  { peer: PEER, isStreamed: true },
);
