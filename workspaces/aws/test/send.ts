// The sender of the shared suites: a web request through the platform, its result as a response.
import type { HttpServerProvider } from '@leyyo/server';
import type { AwsLambdaProvider } from '@leyyo/server-aws';
import type { AwsHttpEvent } from '@leyyo/server-aws';

/** The address API Gateway saw the suite's client come from (`sourceIp`). */
export const PEER = '10.0.0.1';

/** A web request as an HTTP API (payload 2.0) event, and the Lambda result as a response. */
export async function send(server: HttpServerProvider, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const bytes = new Uint8Array(await request.arrayBuffer());
  const event: AwsHttpEvent = {
    version: '2.0',
    rawPath: url.pathname,
    rawQueryString: url.search.slice(1),
    headers: Object.fromEntries(request.headers),
    ...(bytes.length === 0 ? {} : { body: Buffer.from(bytes).toString('base64') }),
    isBase64Encoded: true,
    requestContext: { requestId: 'api-1', http: { method: request.method, sourceIp: PEER } },
  };
  const result = await (server as AwsLambdaProvider).invoke(event, { awsRequestId: 'aws-1' });
  const headers = new Headers(result.headers ?? {});
  for (const cookie of result.cookies ?? []) {
    headers.append('Set-Cookie', cookie);
  }
  // The platform decodes a base64 body (bytes, a static file) before the client gets it.
  const body = result.isBase64Encoded ? Buffer.from(result.body, 'base64') : result.body;
  return new Response(result.body === '' ? null : body, {
    status: result.statusCode,
    headers,
  });
}
