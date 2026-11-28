import { guardSuite } from '@leyyo/server-testing';

guardSuite(3, '@leyyo/server-gcp', () => import('@leyyo/server-gcp'), [
  '@leyyo/core',
  '@leyyo/server',
]);
