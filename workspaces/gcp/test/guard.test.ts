import { guardSuite } from '@leyyo/server/testing/suite';

guardSuite(3, '@leyyo/server-gcp', () => import('@leyyo/server-gcp'), [
  '@leyyo/core',
  '@leyyo/server',
]);
