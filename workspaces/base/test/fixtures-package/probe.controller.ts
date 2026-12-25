import { Fqn, Output, packageGuard } from '@leyyo/core';
import { Get } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';

// Stands in for a package of Leyyo with a route of its own, as `@leyyo/app-infra`.
packageGuard.register('@leyyo/probe-fixture', import.meta.url);

@Controller({ path: '/leyyo/package-probe' })
@Fqn('leyyo.probe.PackageProbeController')
export class PackageProbeController {
  @Get()
  @Output('string')
  probe(): string {
    return 'ok';
  }
}
