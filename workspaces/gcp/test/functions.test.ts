import { GoogleFunctionsProvider } from '@leyyo/server-gcp';
import { serverSuite } from '@leyyo/server/testing/suite';
import { send } from './send.ts';

// The Functions Framework decodes the path itself; a body it cannot parse reaches Leyyo.
serverSuite(1, (http) => GoogleFunctionsProvider.create().http(http).attach(), send, {
  isPathRefusedByPlatform: true,
  isHeaderWrittenByProvider: true,
});
