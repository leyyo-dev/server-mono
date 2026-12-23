import { ExpressProvider } from '@leyyo/server-express';
import { platformSuite } from '@leyyo/server-testing';

platformSuite(9, (http) => ExpressProvider.create().http(http).attach());
