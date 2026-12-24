import { strict as assert } from 'node:assert';
import { connect } from 'node:net';
import { afterEach, describe, test, vi } from 'vitest';
import { NoInput, Output, provider, type HandlerContext } from '@leyyo/core';
import { Patch } from '@leyyo/common-http';
import { Controller, HTTP_REQUEST, httpServer, StreamBody } from '@leyyo/server';
import { NodeHttpProvider } from '@leyyo/server-node';

/** The bodies the route got, as the server handed them over. */
const received: number[][] = [];

@Controller({ path: '/uploads' })
class ChunkController {
  @Patch('/:id')
  @NoInput()
  @Output('undefined')
  chunk(_input: unknown, ctx?: HandlerContext): Promise<undefined> {
    received.push([...(ctx?.find(HTTP_REQUEST)?.rawBody ?? [])]);
    return Promise.resolve(undefined);
  }
}

/** What the streamed route saw: the pieces of its stream, its body, and how the stream ended. */
const streamed: { pieces: number[][]; body: unknown; hasRaw: boolean; ended: string }[] = [];

@Controller({ path: '/streams' })
class StreamController {
  @Patch('/:id')
  @StreamBody()
  @NoInput()
  @Output('undefined')
  async chunk(_input: unknown, ctx?: HandlerContext): Promise<undefined> {
    const request = ctx?.find(HTTP_REQUEST);
    const seen = {
      pieces: [] as number[][],
      body: request?.body,
      hasRaw: request?.rawBody !== undefined,
      ended: 'none',
    };
    streamed.push(seen);
    if (request?.bodyStream === undefined) {
      return undefined;
    }
    try {
      for await (const piece of request.bodyStream) {
        seen.pieces.push([...piece]);
      }
      seen.ended = 'end';
    } catch (e) {
      seen.ended = e instanceof Error ? e.name : 'unknown';
      throw e;
    }
    return undefined;
  }

  /** Reads the first piece of the body and answers. */
  @Patch('/:id/head')
  @StreamBody()
  @NoInput()
  @Output('undefined')
  async head(_input: unknown, ctx?: HandlerContext): Promise<undefined> {
    for await (const piece of ctx?.find(HTTP_REQUEST)?.bodyStream ?? []) {
      streamed.push({ pieces: [[piece.length]], body: undefined, hasRaw: false, ended: 'left' });
      break;
    }
    return undefined;
  }
}

afterEach(async () => {
  streamed.length = 0;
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

describe('a streamed body (@StreamBody)', () => {
  test('[server-t588] reaches its route as a stream; JSON on the same route is read whole', async () => {
    const server = NodeHttpProvider.create()
      .http({ port: 0, host: '127.0.0.1', bodyLimitBytes: 64 })
      .attach();
    httpServer.mount({ controllers: [StreamController] });
    const { port } = await server.listen();
    const bytes = await fetch(`http://127.0.0.1:${String(port)}/streams/a`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/offset+octet-stream' },
      body: Uint8Array.from([1, 2, 3, 4]),
    });
    assert.equal(bytes.status, 204);
    const json = await fetch(`http://127.0.0.1:${String(port)}/streams/b`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: '{"a":1}',
    });
    assert.equal(json.status, 204);
    const first = streamed.at(0);
    const second = streamed.at(1);
    assert.deepEqual(first?.pieces.flat(), [1, 2, 3, 4]);
    assert.equal(first.ended, 'end');
    assert.equal(first.body, undefined);
    assert.equal(first.hasRaw, false);
    assert.deepEqual(second?.body, { a: 1 });
    assert.equal(second.hasRaw, true);
    assert.equal(second.ended, 'none');
  });

  test('[server-t589] fails where the client went, after the bytes that arrived; past the limit it is 413', async () => {
    const server = NodeHttpProvider.create()
      .http({ port: 0, host: '127.0.0.1', bodyLimitBytes: 64 })
      .attach();
    httpServer.mount({ controllers: [StreamController] });
    const { port } = await server.listen();
    const socket = connect(port, '127.0.0.1', () => {
      socket.write(
        'PATCH /streams/a HTTP/1.1\r\nHost: x\r\n' +
          'Content-Type: application/offset+octet-stream\r\nContent-Length: 50\r\n\r\n',
      );
      socket.write(Buffer.from([7, 8, 9]), () => {
        setTimeout(() => socket.destroy(), 50);
      });
    });
    socket.on('error', () => undefined);
    await vi.waitFor(() => {
      assert.notEqual(streamed.at(0)?.ended ?? 'none', 'none');
    });
    assert.deepEqual(streamed.at(0)?.pieces.flat(), [7, 8, 9]);
    assert.notEqual(streamed.at(0)?.ended, 'end');
    const large = await fetch(`http://127.0.0.1:${String(port)}/streams/b`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(100),
    });
    assert.equal(large.status, 413);
    assert.equal(streamed[1]?.ended, 'BodyTooLargeError');
  });

  test('[server-t716] a body its route leaves half read is drained: the next request on the connection is answered and the server closes', async () => {
    const size = 3 * 1024 * 1024;
    const server = NodeHttpProvider.create()
      .http({ port: 0, host: '127.0.0.1', bodyLimitBytes: size })
      .attach();
    httpServer.mount({ controllers: [StreamController] });
    const { port } = await server.listen();
    let answers = '';
    const statuses = (): number => answers.split('HTTP/1.1 204').length - 1;
    const request =
      'PATCH /streams/a/head HTTP/1.1\r\nHost: x\r\n' +
      `Content-Type: application/offset+octet-stream\r\nContent-Length: ${String(size)}\r\n\r\n`;
    const socket = connect(port, '127.0.0.1');
    socket.on('error', () => undefined);
    socket.on('data', (data: Buffer) => {
      answers += data.toString('latin1');
    });
    try {
      for (const sent of [1, 2]) {
        socket.write(request);
        socket.write(Buffer.alloc(size, 1));
        await vi.waitFor(() => {
          assert.equal(statuses(), sent);
        });
      }
      assert.equal(streamed.length, 2);
    } finally {
      socket.destroy();
    }
  });
});
