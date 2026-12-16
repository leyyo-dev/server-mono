import type { HttpServerProvider } from '@leyyo/server';
import { CloudflareWorkersProvider } from '@leyyo/server-cloudflare';
import { serverSuite } from '@leyyo/server-testing';

/** The address Cloudflare writes for the suite's client. */
const PEER = '203.0.113.5';

/** Cloudflare's front end: the client's address in `CF-Connecting-IP`, as it writes it. */
const send = (server: HttpServerProvider, request: Request): Promise<Response> => {
  const headers = new Headers(request.headers);
  headers.set('cf-connecting-ip', PEER);
  return (server as CloudflareWorkersProvider).fetch(new Request(request, { headers }));
};

serverSuite(1, (http) => CloudflareWorkersProvider.create().http(http).attach(), send, {
  peer: PEER,
  isStreamed: true,
});
