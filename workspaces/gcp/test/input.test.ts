import { GoogleFunctionsProvider } from '@leyyo/server-gcp';
import { inputSuite } from '@leyyo/server/testing';
import { send } from './send.ts';

// The Functions Framework parses JSON first, strictly, and answers other JSON with its own 400.
inputSuite((http) => GoogleFunctionsProvider.create().http(http).attach(), send, {
  isJsonRefusedByPlatform: true,
});
