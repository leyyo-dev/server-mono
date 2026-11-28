import { guardSuite } from '@leyyo/server-testing';

guardSuite(2, '@leyyo/server-fastify', () => import('@leyyo/server-fastify'), [
  '@leyyo/core',
  '@leyyo/server',
]);
