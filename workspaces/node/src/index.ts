// The guard first: a second copy fails before any of its code runs.
import './guard.ts';
// @leyyo/server next: it loads @leyyo/core and the http-server area.
import '@leyyo/server';
// The platform catalog: at start, a container platform seen without its preset is a developer
// warning (`leyyo.platform.preset.missing`), so the application need not import it for that.
import '@leyyo/platform';

export {
  NodeHttpProvider,
  NodeHttpSetup,
  type NodeHttpOptions,
  type NodeHttpSetupOptions,
} from './node.ts';
