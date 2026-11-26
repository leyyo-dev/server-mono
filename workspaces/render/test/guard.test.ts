import { guardSuite } from '@leyyo/server/testing/suite';

guardSuite(2, '@leyyo/server-render', () => import('@leyyo/server-render'), [
  '@leyyo/core',
  '@leyyo/server',
]);
