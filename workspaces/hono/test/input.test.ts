import { HonoNodeProvider } from '@leyyo/server-hono/node';
import { inputSuite } from '@leyyo/server-testing';

inputSuite((http) => HonoNodeProvider.create().http(http).attach());
