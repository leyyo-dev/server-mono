import { guardSuite } from '@leyyo/server/testing';

guardSuite(3, '@leyyo/server-aws', () => import('@leyyo/server-aws'), [
  '@leyyo/core',
  '@leyyo/server',
]);
