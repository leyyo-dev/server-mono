import { guardSuite } from '@leyyo/server-testing';

guardSuite(2, '@leyyo/server-koa', () => import('@leyyo/server-koa'), [
  '@leyyo/core',
  '@leyyo/server',
]);
