import { AwsLambdaProvider } from '@leyyo/server-aws';
import { platformSuite } from '@leyyo/server-testing';

platformSuite(9, (http) => AwsLambdaProvider.create().http(http).attach());
