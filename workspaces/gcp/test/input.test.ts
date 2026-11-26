import { GoogleFunctionsProvider } from '@leyyo/server-gcp';
import { inputSuite } from '@leyyo/server/testing/suite';
import { send } from './send.ts';

// The framework's parsers never refuse a body here (`bodyParsers`); Leyyo reads it like elsewhere.
inputSuite((http) => GoogleFunctionsProvider.create().http(http).attach(), send);
