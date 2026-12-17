import { guardSuite } from '@leyyo/server-testing';

guardSuite(2, '@leyyo/server-node', () => import('@leyyo/server-node'), [
  '@leyyo/core',
  '@leyyo/server',
  '@leyyo/platform',
]);
