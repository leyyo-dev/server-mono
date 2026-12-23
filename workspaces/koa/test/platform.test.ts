import { KoaProvider } from '@leyyo/server-koa';
import { platformSuite } from '@leyyo/server-testing';

platformSuite(9, (http) => KoaProvider.create().http(http).attach());
