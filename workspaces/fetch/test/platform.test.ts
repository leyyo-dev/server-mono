import { FetchProvider } from '@leyyo/server-fetch';
import { platformSuite } from '@leyyo/server-testing';

platformSuite(9, (http) => FetchProvider.create().http(http).attach());
