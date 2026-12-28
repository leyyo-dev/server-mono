// The guard first: a second copy fails before any of its code runs.
import './leyyo/guard.ts';
// @leyyo/server next: it loads @leyyo/core and the http-server area.
import '@leyyo/server';

export { HonoProvider, HonoSetup, type HonoOptions, type HonoSetupOptions } from './hono.ts';
// Hono is installed by this package only; applications import it from here (one copy).
export { Hono, type Context, type MiddlewareHandler } from 'hono';
