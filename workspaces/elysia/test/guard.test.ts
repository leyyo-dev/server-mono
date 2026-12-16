import { guardSuite } from '@leyyo/server-testing';

guardSuite(2, '@leyyo/server-elysia', () => import('@leyyo/server-elysia'), [
  '@leyyo/core',
  '@leyyo/server',
  '@leyyo/server-fetch',
]);
