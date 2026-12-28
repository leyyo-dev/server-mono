// The guard first: a second copy fails before any of its code runs.
import './leyyo/guard.ts';
// @leyyo/server next: it loads @leyyo/core and the http-server area.
import '@leyyo/server';

export {
  ElysiaProvider,
  ElysiaSetup,
  type ElysiaOptions,
  type ElysiaSetupOptions,
} from './elysia.ts';
// Elysia is installed by this package only; applications import it from here (one copy).
export { Elysia, type AnyElysia, type Context } from 'elysia';
