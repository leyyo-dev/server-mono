// The function of the entry test (server-644): bundled by `entrySuite` and called by a main
// script of another folder, as the platform's runtime calls it.
import type { AddressInfo } from 'node:net';
import { packageAssets } from '@leyyo/core';
import { httpStatic } from '@leyyo/server';
import { GoogleFunctionsProvider } from '@leyyo/server-gcp';
import { getTestServer } from '@google-cloud/functions-framework/testing';

httpStatic.serve('/static');
GoogleFunctionsProvider.create().attach();
// The entry module registers the function; the handler is never asked for here.
GoogleFunctionsProvider.register('entry');

/** The status and the body the handler answers `GET path` with, and the application's assets. */
export async function call(
  path: string,
): Promise<{ status: number; body: string; appDir: string }> {
  const server = getTestServer('entry');
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = String((server.address() as AddressInfo).port);
    const response = await fetch(`http://127.0.0.1:${port}${path}`);
    return { status: response.status, body: await response.text(), appDir: packageAssets.appDir };
  } finally {
    server.close();
  }
}
