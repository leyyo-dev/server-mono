import { guardSuite } from '@leyyo/server/testing/suite';

guardSuite(2, '@leyyo/server-node', () => import('@leyyo/server-node'), [
  '@leyyo/core',
  '@leyyo/server',
]);
