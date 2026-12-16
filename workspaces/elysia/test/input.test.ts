import { ElysiaNodeProvider } from '@leyyo/server-elysia/node';
import { inputSuite } from '@leyyo/server-testing';

inputSuite((http) => ElysiaNodeProvider.create().http(http).attach());
