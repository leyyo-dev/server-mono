import { guardSuite } from '@leyyo/server/testing/suite';

guardSuite(2, '@leyyo/server-express', () => import('@leyyo/server-express'), [
  '@leyyo/core',
  '@leyyo/server',
]);
