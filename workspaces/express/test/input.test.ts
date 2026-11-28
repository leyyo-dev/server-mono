import { ExpressProvider } from '@leyyo/server-express';
import { inputSuite } from '@leyyo/server-testing';

inputSuite((http) => ExpressProvider.create().http(http).attach());
