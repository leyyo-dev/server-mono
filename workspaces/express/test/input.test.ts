import { ExpressProvider } from '@leyyo/server-express';
import { inputSuite } from '@leyyo/server/testing/suite';

inputSuite((http) => ExpressProvider.create().http(http).attach());
