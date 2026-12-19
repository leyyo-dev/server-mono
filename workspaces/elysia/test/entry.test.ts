import { fileURLToPath } from 'node:url';
import { entrySuite } from '@leyyo/server-testing';
import { build } from 'esbuild';

entrySuite({
  id: 'server-t650',
  entry: fileURLToPath(new URL('entry/function.ts', import.meta.url)),
  build,
});
