import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll } from 'vitest';
import type { HttpServerProvider } from '@leyyo/server';
import { functionsFramework, GoogleFunctionsProvider } from '@leyyo/server-gcp';
import { getTestServer } from '@google-cloud/functions-framework/testing';
import { serverSuite } from '@leyyo/server/testing';

let listening: Promise<string> | undefined;
let testServer: Server | undefined;

/** The Functions Framework's own server around the provider, on a free port. */
function originOf(server: HttpServerProvider): Promise<string> {
  listening ??= new Promise((resolve) => {
    functionsFramework.http('suite', (req, res) =>
      (server as GoogleFunctionsProvider).invoke(req, res),
    );
    const created = getTestServer('suite');
    testServer = created;
    created.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${String((created.address() as AddressInfo).port)}`);
    });
  });
  return listening;
}

/** A web request through the Functions Framework, as Cloud Run functions runs it. */
async function send(server: HttpServerProvider, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const bytes = new Uint8Array(await request.arrayBuffer());
  return fetch(`${await originOf(server)}${url.pathname}${url.search}`, {
    method: request.method,
    headers: request.headers,
    redirect: request.redirect,
    ...(bytes.length === 0 ? {} : { body: bytes }),
  });
}

afterAll(() => {
  testServer?.close();
});

// The Functions Framework parses JSON first and answers a malformed body with its own 400; it
// decodes the path itself too.
serverSuite(1, (http) => GoogleFunctionsProvider.create().http(http).attach(), send, {
  isJsonRefusedByPlatform: true,
  isPathRefusedByPlatform: true,
  isHeaderWrittenByProvider: true,
});
