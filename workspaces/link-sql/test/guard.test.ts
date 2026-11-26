import { guardSuite } from '@leyyo/server/testing/suite';

guardSuite(1, '@leyyo/server-link-sql', () => import('@leyyo/server-link-sql'), [
  '@leyyo/core',
  '@leyyo/server',
  '@leyyo/sql',
]);
