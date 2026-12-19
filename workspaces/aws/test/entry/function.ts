// The function of the entry test (server-644): bundled by `entrySuite` and called by a main
// script of another folder, as Lambda's runtime calls it.
import { packageAssets } from '@leyyo/core';
import { httpStatic } from '@leyyo/server';
import { AwsLambdaProvider, type AwsLambdaResult } from '@leyyo/server-aws';

httpStatic.serve('/static');
AwsLambdaProvider.create().attach();

const handler = AwsLambdaProvider.handler();

/** The status and the body the handler answers `GET path` with, and the application's assets. */
export async function call(
  path: string,
): Promise<{ status: number; body: string; appDir: string }> {
  const result: AwsLambdaResult = await handler({
    version: '2.0',
    rawPath: path,
    rawQueryString: '',
    headers: {},
    requestContext: { requestId: 'api-1', http: { method: 'GET', sourceIp: '10.0.0.1' } },
  });
  return {
    status: result.statusCode,
    body: result.isBase64Encoded ? Buffer.from(result.body, 'base64').toString() : result.body,
    appDir: packageAssets.appDir,
  };
}
