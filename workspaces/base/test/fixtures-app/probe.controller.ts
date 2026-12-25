import { Fqn, Output } from '@leyyo/core';
import { Get } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';

// A class of an application (its own package.json) that has a name of Leyyo.
@Controller({ path: '/leyyo/probe' })
@Fqn('leyyo.probe.ProbeController')
export class ProbeController {
  @Get()
  @Output('string')
  probe(): string {
    return 'ok';
  }
}
