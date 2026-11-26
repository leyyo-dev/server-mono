import { guardSuite } from '@leyyo/server/testing/suite';

guardSuite(3, '@leyyo/server-aws', () => import('@leyyo/server-aws'), [
  '@leyyo/core',
  '@leyyo/server',
]);
