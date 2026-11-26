import { AwsLambdaProvider } from '@leyyo/server-aws';
import { inputSuite } from '@leyyo/server/testing/suite';
import { send } from './send.ts';

inputSuite((http) => AwsLambdaProvider.create().http(http).attach(), send);
