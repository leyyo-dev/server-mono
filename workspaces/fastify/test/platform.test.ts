import { FastifyProvider } from '@leyyo/server-fastify';
import { platformSuite } from '@leyyo/server-testing';

platformSuite(9, (http) => FastifyProvider.create().http(http).attach());
