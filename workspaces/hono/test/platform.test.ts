import { HonoNodeProvider } from '@leyyo/server-hono/node';
import { platformSuite } from '@leyyo/server-testing';

platformSuite(9, (http) => HonoNodeProvider.create().http(http).attach());
