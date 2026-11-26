import { AzureFunctionsProvider } from '@leyyo/server-azure';
import { serverSuite } from '@leyyo/server/testing/suite';
import { send } from './send.ts';

serverSuite(1, (http) => AzureFunctionsProvider.create().http(http).attach(), send);
