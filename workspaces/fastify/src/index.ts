// The guard first: a second copy fails before any of its code runs.
import './leyyo/guard.ts';
// @leyyo/server next: it loads @leyyo/core and the http-server area.
import '@leyyo/server';

export { FastifyProvider, FastifySetup, type FastifySetupOptions } from './fastify.ts';
// Fastify is installed by this package only; applications import it from here (one copy).
export {
  default as fastify,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';
