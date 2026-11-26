import { FastifyProvider } from '@leyyo/server-fastify';
import { inputSuite } from '@leyyo/server/testing/suite';

inputSuite((http) => FastifyProvider.create().http(http).attach());
