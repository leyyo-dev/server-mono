import { guardSuite } from '@leyyo/server-testing';

guardSuite(2, '@leyyo/server-cloudflare', () => import('@leyyo/server-cloudflare'), [
  '@leyyo/core',
  '@leyyo/server',
  '@leyyo/server-fetch',
]);
