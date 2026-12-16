import { guardSuite } from '@leyyo/server-testing';

guardSuite(2, '@leyyo/server-hono', () => import('@leyyo/server-hono'), [
  '@leyyo/core',
  '@leyyo/server',
  '@leyyo/server-fetch',
]);
