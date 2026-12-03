// A streamed answer of a fetch platform goes out as it comes, as the body stream of the Response.
import { afterAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { developerWarnings, Field, lifecycle, Output } from '@leyyo/core';
import { EventStream, Get } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { FetchProvider } from '@leyyo/server-fetch';

class TickDto {
  @Field('leyyo.core.PlainText')
  title!: string;
}

/** How many ticks the endless feed made, and whether it was stopped. */
const feed = { made: 0, isStopped: false };

@Controller({ path: '/feeds' })
export class FeedController {
  /** An endless feed: a tick every 10 ms until the client leaves. */
  @Get('/endless')
  @EventStream()
  @Output(TickDto)
  async *endless(): AsyncIterable<TickDto> {
    try {
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        feed.made++;
        yield Object.assign(new TickDto(), { title: `tick-${String(feed.made)}` });
      }
    } finally {
      feed.isStopped = true;
    }
  }
}

const warned = vi.spyOn(developerWarnings, 'warn');
FetchProvider.create().http({ contextPath: 'fn' }).attach();
const handler = FetchProvider.handler();

afterAll(async () => {
  await lifecycle.stop();
});

describe('a streamed answer on a fetch platform', () => {
  test('[server-t477] an endless event stream sends its events as they come and stops when the client leaves', async () => {
    const response = await handler(new Request('https://example.test/fn/feeds/endless'));
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream/);
    assert.ok(
      !warned.mock.calls.some(([key]) => key === 'leyyo.http.event.stream.buffered'),
      'a fetch platform streams, so the route is not warned of',
    );
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes('tick-2')) {
      const step = await reader.read();
      assert.equal(step.done, false, 'the endless stream does not end by itself');
      text += decoder.decode(step.value, { stream: true });
    }
    assert.match(text, /tick-1/);
    await reader.cancel();
    await vi.waitFor(() => {
      assert.equal(feed.isStopped, true);
    });
  });
});
