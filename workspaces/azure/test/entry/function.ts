// The function of the entry test (server-644): bundled by `entrySuite` and called by a main
// script of another folder, as the platform's runtime calls it.
import { packageAssets } from '@leyyo/core';
import { httpStatic } from '@leyyo/server';
import { azureFunctions, AzureFunctionsProvider } from '@leyyo/server-azure';

httpStatic.serve('/static');
AzureFunctionsProvider.create().attach();

const handler = AzureFunctionsProvider.handler();

/** The status and the body the handler answers `GET path` with, and the application's assets. */
export async function call(
  path: string,
): Promise<{ status: number; body: string; appDir: string }> {
  const request = new azureFunctions.HttpRequest({
    method: 'GET',
    url: `http://localhost${path}`,
    headers: {},
    params: { path: path.slice(1) },
  });
  const context = new azureFunctions.InvocationContext({ invocationId: 'inv-1' });
  const result = await handler(request, context);
  return {
    status: result.status ?? 200,
    body:
      typeof result.body === 'string'
        ? result.body
        : Buffer.from(result.body as Uint8Array).toString(),
    appDir: packageAssets.appDir,
  };
}
