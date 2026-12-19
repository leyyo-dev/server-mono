import { fileURLToPath } from 'node:url';
import { entrySuite } from '@leyyo/server-testing';
import { build } from 'esbuild';

entrySuite({
  id: 'server-t647',
  entry: fileURLToPath(new URL('entry/function.ts', import.meta.url)),
  build,
  // Only the Functions host has it; the SDK asks for it when a function is registered.
  external: ['@azure/functions-core'],
});
