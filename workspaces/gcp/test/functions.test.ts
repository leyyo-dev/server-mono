import { GoogleFunctionsProvider } from '@leyyo/server-gcp';
import { serverSuite } from '@leyyo/server/testing';
import { send } from './send.ts';

// The Functions Framework parses JSON first and answers a malformed body with its own 400; it
// decodes the path itself too.
serverSuite(1, (http) => GoogleFunctionsProvider.create().http(http).attach(), send, {
  isJsonRefusedByPlatform: true,
  isPathRefusedByPlatform: true,
  isHeaderWrittenByProvider: true,
});
