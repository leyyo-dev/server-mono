import { AwsLambdaProvider } from '@leyyo/server-aws';
import { serverSuite } from '@leyyo/server/testing/suite';
import { send } from './send.ts';

serverSuite(1, (http) => AwsLambdaProvider.create().http(http).attach(), send);
