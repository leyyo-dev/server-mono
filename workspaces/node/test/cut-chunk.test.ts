import { strict as assert } from 'node:assert';
import { connect } from 'node:net';
import { afterEach, describe, test, vi } from 'vitest';
import { Input, Output, provider, type HandlerContext } from '@leyyo/core';
import { Patch } from '@leyyo/common-http';
import { Controller, HTTP_REQUEST, httpServer } from '@leyyo/server';
import { NodeHttpProvider } from '@leyyo/server-node';

/** The bodies the route got, as the server handed them over. */
const received: number[][] = [];

@Controller({ path: '/uploads' })
class ChunkController {
  @Patch('/:id')
  @Input('unknown')
  @Output('undefined')
  chunk(_input: unknown, ctx?: HandlerContext): Promise<undefined> {
    received.push([...(ctx?.find(HTTP_REQUEST)?.rawBody ?? [])]);
    return Promise.resolve(undefined);
  }
}

afterEach(async () => {
  received.length = 0;
  await httpServer.close();
  httpServer.$testReset();
  provider.$testClear('http-server');
});

describe('a cut tus chunk', () => {
  test('[server-t554] reaches its route with the bytes that arrived when the client goes mid-body', async () => {
    const server = NodeHttpProvider.create().http({ port: 0, host: '127.0.0.1' }).attach();
    httpServer.mount({ controllers: [ChunkController] });
    const { port } = await server.listen();
    const socket = connect(port, '127.0.0.1', () => {
      socket.write(
        'PATCH /uploads/a HTTP/1.1\r\nHost: x\r\nTus-Resumable: 1.0.0\r\n' +
          'Content-Type: application/offset+octet-stream\r\nUpload-Offset: 0\r\n' +
          'Content-Length: 1000\r\n\r\n',
      );
      socket.write(Buffer.from([7, 8, 9, 10]), () => {
        // The client goes before the rest of its 1000 bytes
        setTimeout(() => socket.destroy(), 50);
      });
    });
    socket.on('error', () => undefined);
    await vi.waitFor(() => {
      assert.equal(received.length, 1);
    });
    assert.deepEqual(received[0], [7, 8, 9, 10]);
  });
});
