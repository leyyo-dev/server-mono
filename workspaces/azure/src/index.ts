// The guard first: a second copy fails before any of its code runs.
import './leyyo/guard.ts';
// @leyyo/server next: it loads @leyyo/core and the http-server area.
import '@leyyo/server';

export {
  AzureFunctionsProvider,
  AzureFunctionsSetup,
  type AzureFunctionsOptions,
  type AzureFunctionsSetupOptions,
  type AzureRegisterOptions,
} from './functions.ts';
export { AzureFunctionsConfig } from './config/functions.config.ts';

/** The Azure Functions library this package installs; applications take it from here. */
export * as azureFunctions from '@azure/functions';
