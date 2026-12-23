import { ElysiaNodeProvider } from '@leyyo/server-elysia/node';
import { platformSuite } from '@leyyo/server-testing';

platformSuite(9, (http) => ElysiaNodeProvider.create().http(http).attach());
