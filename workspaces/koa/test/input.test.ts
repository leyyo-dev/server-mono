import { KoaProvider } from '@leyyo/server-koa';
import { inputSuite } from '@leyyo/server-testing';

inputSuite((http) => KoaProvider.create().http(http).attach());
