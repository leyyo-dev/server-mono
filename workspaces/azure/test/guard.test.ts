import { guardSuite } from '@leyyo/server/testing';

guardSuite(3, '@leyyo/server-azure', () => import('@leyyo/server-azure'), [
  '@leyyo/core',
  '@leyyo/server',
]);
