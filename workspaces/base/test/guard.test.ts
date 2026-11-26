import { guardSuite } from '@leyyo/server/testing/suite';

guardSuite(2, '@leyyo/server', () => import('@leyyo/server'));
