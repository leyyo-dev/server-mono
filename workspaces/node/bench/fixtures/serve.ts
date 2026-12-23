// The worker of the `node:http` bench: the bench application on a port of its own thread, so the
// client of the bench does not share the event loop with the server. Only `request.bench.ts`
// starts this file.
import { parentPort } from 'node:worker_threads';
import { httpServer } from '@leyyo/server';
import { NodeHttpProvider } from '@leyyo/server-node';
import { defineResources } from '../../../base/bench/fixtures/shop.ts';

// The default log writer of the core writes to stdout; the bench reads the port only.
process.stdout.write = (): boolean => true;

const node = NodeHttpProvider.create().http({ port: 0, host: '127.0.0.1' }).attach();
httpServer.mount({ controllers: defineResources(2) });
await httpServer.listen();
const address = node.native.address();
parentPort?.postMessage(typeof address === 'object' && address !== null ? address.port : 0);
parentPort?.on('message', () => {
  void httpServer.close().then(() => {
    parentPort?.close();
  });
});
