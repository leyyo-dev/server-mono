// The guard first: a second copy fails before any of its code runs.
import './leyyo/guard.ts';
// @leyyo/server next: it loads @leyyo/core and the http-server area.
import '@leyyo/server';

export {
  GoogleFunctionsProvider,
  GoogleFunctionsSetup,
  type GoogleFunctionsOptions,
  type GoogleFunctionsSetupOptions,
} from './functions.ts';
export { GoogleFunctionsConfig } from './config/functions.config.ts';

/** The Functions Framework this package installs; applications take it from here. */
export * as functionsFramework from '@google-cloud/functions-framework';
