import { guardSuite } from '@leyyo/server-testing';

guardSuite(2, '@leyyo/server', () => import('@leyyo/server'));
