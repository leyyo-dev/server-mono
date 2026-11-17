import { Field, Input, Output, type HandlerContext } from '@leyyo/core';
import { Get, Query } from '@leyyo/common-http';
import { Controller, HTTP_RESPONSE } from '@leyyo/server';

/** The query of the echo route: `?word=...`. */
export class EchoQuery {
  @Query() @Field('leyyo.core.PlainText') word!: string;
}

/** What the echo route answers: the word it got. */
export class EchoDto {
  @Field('leyyo.core.PlainText') word!: string;
}

/**
 * Defines the controller of the function platforms' tests, on its call (the decorators register
 * it then, never by importing this module): `GET /echo?word=a` answers `{ word: 'a' }`; the word
 * `cookies` also sets the cookies `a=1` and `b=2`.
 */
export function defineEchoController(): abstract new () => unknown {
  @Controller({ path: '/echo' })
  class EchoController {
    /**
     *
     */
    @Get()
    @Input(EchoQuery)
    @Output(EchoDto)
    echo(input: EchoQuery, ctx?: HandlerContext): EchoDto {
      if (input.word === 'cookies') {
        ctx?.find(HTTP_RESPONSE)?.setCookie('a', '1');
        ctx?.find(HTTP_RESPONSE)?.setCookie('b', '2');
      }
      return Object.assign(new EchoDto(), { word: input.word });
    }
  }
  return EchoController;
}
