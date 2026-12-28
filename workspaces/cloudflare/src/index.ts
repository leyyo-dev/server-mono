// The guard first: a second copy fails before any of its code runs.
import './leyyo/guard.ts';
// @leyyo/server next: it loads @leyyo/core and the http-server area.
import '@leyyo/server';

export {
  CloudflareWorkersProvider,
  CloudflareWorkersSetup,
  type CloudflareWorkersOptions,
  type CloudflareWorkersSetupOptions,
} from './workers.ts';
