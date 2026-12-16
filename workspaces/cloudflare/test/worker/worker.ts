// The Worker of the workerd test (workerd.test.ts): bundled as wrangler would and run on workerd,
// the runtime of Cloudflare Workers, through Miniflare.
import { CALL_REQUEST, Field, Input, NoInput, Output, type HandlerContext } from '@leyyo/core';
import { Body, EventStream, Get, Post } from '@leyyo/common-http';
import { Controller, faasCall } from '@leyyo/server';
import { defineEchoController } from '@leyyo/server/testing';
import { CloudflareWorkersProvider } from '@leyyo/server-cloudflare';

class NoteDto {
  @Body()
  @Field('leyyo.core.PlainText')
  text!: string;
}

class TickDto {
  @Field('leyyo.core.PlainText')
  title!: string;
}

/** Defines the controller of the workerd test, on its call (the decorators register it then). */
function defineWorkerController(): abstract new () => unknown {
  @Controller({ path: '/worker' })
  class WorkerController {
    /** A JSON body. */
    @Post('/note')
    @Input(NoteDto)
    @Output('unknown')
    note(input: NoteDto): Record<string, unknown> {
      return { text: input.text };
    }

    /** What the call knows of the platform: its peer, invocation id and a text binding. */
    @Get('/call')
    @NoInput()
    @Output('unknown')
    call(_input: undefined, ctx?: HandlerContext): Record<string, unknown> {
      return {
        peer: ctx?.find(CALL_REQUEST)?.peer ?? null,
        invocationId: faasCall.invocationId ?? null,
        deployEnv: process.env['DEPLOY_ENV'] ?? null,
      };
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
  return WorkerController;
}

defineWorkerController();
defineEchoController();
CloudflareWorkersProvider.create().http({ contextPath: 'fn' }).attach();
export default { fetch: CloudflareWorkersProvider.handler() };
