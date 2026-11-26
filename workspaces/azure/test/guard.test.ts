import { guardSuite } from '@leyyo/server/testing/suite';

guardSuite(3, '@leyyo/server-azure', () => import('@leyyo/server-azure'), [
  '@leyyo/core',
  '@leyyo/server',
]);
