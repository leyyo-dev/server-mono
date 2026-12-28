// The guard first: a second copy fails before any of its code runs.
import './leyyo/guard.ts';
// @leyyo/server next: it loads @leyyo/core and the http-server area.
import '@leyyo/server';

export {
  ExpressProvider,
  ExpressSetup,
  type ExpressOptions,
  type ExpressSetupOptions,
} from './express.ts';
// Express is installed by this package only; applications import it from here (one copy).
export { default as express, type Express, type Request, type Response } from 'express';
