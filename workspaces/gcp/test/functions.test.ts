import { GoogleFunctionsProvider } from '@leyyo/server-gcp';
import { serverSuite } from '@leyyo/server/testing/suite';
import { PEER, send } from './send.ts';

// The Functions Framework decodes the path itself; a body it cannot parse reaches Leyyo. It turns
// on Express's `trust proxy` too, which must never reach the peer.
serverSuite(1, (http) => GoogleFunctionsProvider.create().http(http).attach(), send, {
  isPathRefusedByPlatform: true,
  isHeaderWrittenByProvider: true,
  peer: PEER,
});
