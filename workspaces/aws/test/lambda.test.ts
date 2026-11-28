import { AwsLambdaProvider } from '@leyyo/server-aws';
import { serverSuite } from '@leyyo/server-testing';
import { PEER, send } from './send.ts';

serverSuite(1, (http) => AwsLambdaProvider.create().http(http).attach(), send, { peer: PEER });
