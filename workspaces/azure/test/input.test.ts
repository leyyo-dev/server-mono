import { AzureFunctionsProvider } from '@leyyo/server-azure';
import { inputSuite } from '@leyyo/server/testing/suite';
import { send } from './send.ts';

inputSuite((http) => AzureFunctionsProvider.create().http(http).attach(), send);
