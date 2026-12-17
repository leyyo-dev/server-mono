import { guardSuite } from '@leyyo/server-testing';

guardSuite(1, '@leyyo/platform', () => import('@leyyo/platform'), ['@leyyo/core']);
