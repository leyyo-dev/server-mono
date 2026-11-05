// @leyyo/server first: it loads @leyyo/core and the http-server area.
import '@leyyo/server';

export {
  GcpFunctionsProvider,
  GcpFunctionsSetup,
  type GcpFunctionsOptions,
  type GcpFunctionsSetupOptions,
} from './functions.ts';

/** The Functions Framework this package installs; applications take it from here. */
export * as functionsFramework from '@google-cloud/functions-framework';
