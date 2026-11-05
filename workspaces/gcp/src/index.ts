// @leyyo/server first: it loads @leyyo/core and the http-server area.
import '@leyyo/server';

export {
  GoogleFunctionsProvider,
  GoogleFunctionsSetup,
  type GoogleFunctionsOptions,
  type GoogleFunctionsSetupOptions,
} from './functions.ts';

/** The Functions Framework this package installs; applications take it from here. */
export * as functionsFramework from '@google-cloud/functions-framework';
