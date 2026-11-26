// The sender of the shared suites: a web request through the platform, its result as a response.
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll } from 'vitest';
import type { HttpServerProvider } from '@leyyo/server';
import type { GoogleFunctionsProvider } from '@leyyo/server-gcp';
import { functionsFramework } from '@leyyo/server-gcp';
import { getTestServer } from '@google-cloud/functions-framework/testing';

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

/** The address Google's front end saw the suite's client come from. */
export const PEER = '10.0.0.1';

/** A web request through the Functions Framework, as Cloud Run functions runs it. */
export async function send(server: HttpServerProvider, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const bytes = new Uint8Array(await request.arrayBuffer());
  // Google's front end appends the address it saw after what the client sent.
  const headers = new Headers(request.headers);
  const forwarded = headers.get('x-forwarded-for');
  headers.set('x-forwarded-for', `${forwarded === null ? '' : `${forwarded}, `}${PEER}`);
  return fetch(`${await originOf(server)}${url.pathname}${url.search}`, {
    method: request.method,
    headers,
    redirect: request.redirect,
    ...(bytes.length === 0 ? {} : { body: bytes }),
  });
}

afterAll(() => {
  testServer?.close();
});
