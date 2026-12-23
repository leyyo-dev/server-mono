import { AzureFunctionsProvider } from '@leyyo/server-azure';
import { platformSuite } from '@leyyo/server-testing';

platformSuite(9, (http) => AzureFunctionsProvider.create().http(http).attach());
