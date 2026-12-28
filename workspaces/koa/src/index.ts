// The guard first: a second copy fails before any of its code runs.
import './leyyo/guard.ts';
// @leyyo/server next: it loads @leyyo/core and the http-server area.
import '@leyyo/server';

export { KoaProvider, KoaSetup, type KoaOptions, type KoaSetupOptions } from './koa.ts';
// Koa is installed by this package only; applications import it from here (one copy).
export { default as Koa, type Context, type Middleware, type Next } from 'koa';
