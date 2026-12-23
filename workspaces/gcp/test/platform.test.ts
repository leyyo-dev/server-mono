import { GoogleFunctionsProvider } from '@leyyo/server-gcp';
import { platformSuite } from '@leyyo/server-testing';

platformSuite(9, (http) => GoogleFunctionsProvider.create().http(http).attach());
