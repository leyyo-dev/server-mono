// The sender of the shared suites: a web request through the platform, its result as a response.
import type { HttpServerProvider } from '@leyyo/server';
import type { AzureFunctionsProvider } from '@leyyo/server-azure';
import { azureFunctions } from '@leyyo/server-azure';
import { stringifySetCookie } from 'cookie';

/** The address Azure's front end saw the suite's client come from. */
export const PEER = '10.0.0.1';

/** A web request as Azure hands it over, and Azure's response init as a web response. */
export async function send(server: HttpServerProvider, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const bytes = new Uint8Array(await request.arrayBuffer());
  // Azure's front end appends the address it saw, with its port, after what the client sent.
  const sent = Object.fromEntries(request.headers);
  const forwarded = sent['x-forwarded-for'];
  sent['x-forwarded-for'] = `${forwarded === undefined ? '' : `${forwarded}, `}${PEER}:52311`;
  const azureRequest = new azureFunctions.HttpRequest({
    method: request.method,
    url: request.url,
    headers: sent,
    params: { path: url.pathname.slice(1) },
    ...(bytes.length === 0 ? {} : { body: { bytes } }),
  });
  const context = new azureFunctions.InvocationContext({ invocationId: 'inv-1' });
  const result = await (server as AzureFunctionsProvider).invoke(azureRequest, context);
  const headers = new Headers(result.headers);
  for (const cookie of result.cookies ?? []) {
    headers.append(
      'Set-Cookie',
      stringifySetCookie({
        name: cookie.name,
        value: cookie.value,
        ...(cookie.path === undefined ? {} : { path: cookie.path }),
        ...(cookie.maxAge === undefined ? {} : { maxAge: cookie.maxAge }),
        ...(cookie.httpOnly === true ? { httpOnly: true } : {}),
        ...(cookie.sameSite === undefined
          ? {}
          : { sameSite: cookie.sameSite.toLowerCase() as 'lax' | 'strict' | 'none' }),
      }),
    );
  }
  return new Response(result.body === undefined ? null : (result.body as string), {
    status: result.status ?? 200,
    headers,
  });
}
