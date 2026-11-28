import { guardSuite } from '@leyyo/server-testing';

guardSuite(1, '@leyyo/server-link-document', () => import('@leyyo/server-link-document'), [
  '@leyyo/core',
  '@leyyo/server',
  '@leyyo/document',
]);
