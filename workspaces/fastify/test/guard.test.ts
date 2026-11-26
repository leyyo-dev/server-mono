import { guardSuite } from '@leyyo/server/testing/suite';

guardSuite(2, '@leyyo/server-fastify', () => import('@leyyo/server-fastify'), [
  '@leyyo/core',
  '@leyyo/server',
]);
