import { guardSuite } from '@leyyo/server/testing';

guardSuite(2, '@leyyo/server-express', () => import('@leyyo/server-express'), [
  '@leyyo/core',
  '@leyyo/server',
]);
