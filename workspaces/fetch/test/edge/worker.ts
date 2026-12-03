// The application of the edge test (edge.test.ts): bundled and run on workerd, the runtime of
// Cloudflare Workers.
import { Field, Input, Output } from '@leyyo/core';
import { Body, EventStream, Get, Post, Upload, type HttpFile } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { defineEchoController } from '@leyyo/server/testing';
import { FetchProvider } from '@leyyo/server-fetch';

class NoteDto {
  @Body()
  @Field('leyyo.core.PlainText')
  text!: string;
}

class FileDto {
  @Upload()
  @Field('leyyo.http.HttpFile')
  file!: HttpFile;
}

class TickDto {
  @Field('leyyo.core.PlainText')
  title!: string;
}

/** Defines the controller of the edge test, on its call (the decorators register it then). */
function defineEdgeController(): abstract new () => unknown {
  @Controller({ path: '/edge' })
  class EdgeController {
    /** A JSON body. */
    @Post('/note')
    @Input(NoteDto)
    @Output('unknown')
    note(input: NoteDto): Record<string, unknown> {
      return { text: input.text };
    }

    /** A multipart upload. */
    @Post('/file')
    @Input(FileDto)
    @Output('unknown')
    async file(input: FileDto): Promise<Record<string, unknown>> {
      const text = new TextDecoder().decode(await input.file.arrayBuffer());
      return { name: input.file.name, size: input.file.size, isWhole: text === 'abc'.repeat(1000) };
    }

    /** An answer with an ETag. */
    @Get('/big')
    @Output('unknown')
    big(): Record<string, unknown> {
      return { items: Array.from({ length: 300 }, (_v, i) => `item-${String(i)}`) };
    }

    /** An endless event stream: a tick every 10 ms. */
    @Get('/ticks')
    @EventStream()
    @Output(TickDto)
    async *ticks(): AsyncIterable<TickDto> {
      for (let index = 1; ; index++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        yield Object.assign(new TickDto(), { title: `tick-${String(index)}` });
      }
    }
  }
  return EdgeController;
}

defineEdgeController();
defineEchoController();
FetchProvider.create().http({ contextPath: 'fn', etag: true }).attach();
export default { fetch: FetchProvider.handler() };
