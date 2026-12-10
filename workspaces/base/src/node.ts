/**
 * The Node.js parts of the HTTP server (`docs/edge.md` E7 and E8 of leyyo/common-mono): the base
 * of the servers on `node:http` and the streaming of an answer into a Node.js `Writable`. A
 * provider on Node.js imports them from `@leyyo/server/node`; the main entry holds what a fetch
 * runtime can run too.
 */
export { NodeHttpServerProvider, type HttpServerTimeouts } from './server/node-provider.ts';
export { guardStall, logStreamFailure, pipeStream } from './server/stream.ts';
