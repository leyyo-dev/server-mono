import { guardSuite } from '@leyyo/server-testing';

guardSuite(3, '@leyyo/server-fetch', () => import('@leyyo/server-fetch'), [
  '@leyyo/core',
  '@leyyo/server',
]);
