// The function of the real-run test (server-462): bundled by `test/real-run.test.ts` and run by the
// Lambda runtime interface emulator (`ly-lambda` of leyyo/docker-compose).
import '@leyyo/core';
import { AwsLambdaProvider } from '@leyyo/server-aws';
import { defineEchoController } from '@leyyo/server/testing';

defineEchoController();
AwsLambdaProvider.create().http({ contextPath: 'orders-api' }).attach();

/** The handler the runtime calls: `index.handler`. */
export const handler = AwsLambdaProvider.handler();
