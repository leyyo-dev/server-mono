// The guard first: a second copy fails before any of its code runs.
import './guard.ts';
// @leyyo/server next: it loads @leyyo/core and the http-server area.
import '@leyyo/server';

export {
  AwsLambdaProvider,
  AwsLambdaSetup,
  type AwsHttpEvent,
  type AwsLambdaContext,
  type AwsLambdaEvent,
  type AwsLambdaHandlerOptions,
  type AwsLambdaOptions,
  type AwsLambdaResult,
  type AwsLambdaSetupOptions,
  type AwsLambdaTrigger,
  type AwsRestEvent,
} from './lambda.ts';
export { AwsLambdaConfig } from './lambda.config.ts';
