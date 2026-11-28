import { FastifyProvider } from '@leyyo/server-fastify';
import { inputSuite } from '@leyyo/server-testing';

inputSuite((http) => FastifyProvider.create().http(http).attach());
