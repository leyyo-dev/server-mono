// The function of the entry test (server-644): bundled by `entrySuite` and called by a main
// script of another folder, as the platform's runtime calls it.
import { packageAssets } from '@leyyo/core';
import { httpStatic } from '@leyyo/server';
import { ElysiaProvider } from '@leyyo/server-elysia';

httpStatic.serve('/static');
ElysiaProvider.create().attach();

const handler = ElysiaProvider.handler();

/** The status and the body the handler answers `GET path` with, and the application's assets. */
export async function call(
  path: string,
): Promise<{ status: number; body: string; appDir: string }> {
  const response = await handler(new Request(`http://localhost${path}`));
  return { status: response.status, body: await response.text(), appDir: packageAssets.appDir };
}
