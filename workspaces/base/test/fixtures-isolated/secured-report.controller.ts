import {
  AUTH_CLAIMS,
  AUTH_TOKEN,
  Field,
  Fqn,
  type HandlerContext,
  Input,
  Isolated,
  isolated,
  Lazy,
  Output,
  permissionCheck,
} from '@leyyo/core';
import { Get, HTTP_REQUEST, Path } from '@leyyo/common-http';
import { Authenticate, HasPermission, LoadPermissions } from '@leyyo/security';
import { Controller } from '@leyyo/server';

/** The input of the secured routes. */
export class SecuredIdDto {
  @Path()
  @Field('leyyo.core.PlainText')
  id!: string;
}

/** What the worker saw of its caller. */
export class SecuredSeenDto {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('boolean')
  isWorker!: boolean;
  @Field('leyyo.core.PlainText')
  subject!: string;
  @Field('boolean')
  hasToken!: boolean;
  @Field('boolean')
  hasAuthorization!: boolean;
  @Field('boolean')
  canAudit!: boolean;
}

/** An isolated controller whose routes need an authenticated caller with grants. */
@Fqn('server-test.SecuredReportController')
@Lazy()
@Isolated()
@Authenticate()
@LoadPermissions()
@Controller({ path: '/secured' })
export class SecuredReportController {
  /** What the worker saw of the caller the main thread verified. */
  @Get('/:id')
  @HasPermission('reports-read')
  @Input(SecuredIdDto)
  @Output(SecuredSeenDto)
  one(input: SecuredIdDto, ctx: HandlerContext): SecuredSeenDto {
    const claims = ctx.find(AUTH_CLAIMS);
    return Object.assign(new SecuredSeenDto(), {
      id: input.id,
      isWorker: isolated.isWorker,
      subject: typeof claims?.['sub'] === 'string' ? claims['sub'] : '',
      hasToken: ctx.find(AUTH_TOKEN) !== undefined,
      hasAuthorization: ctx.find(HTTP_REQUEST)?.headers['authorization'] !== undefined,
      canAudit: permissionCheck.has('reports-audit'),
    });
  }

  /** A route of a permission the caller does not hold. */
  @Get('/admin/:id')
  @HasPermission('reports-admin')
  @Input(SecuredIdDto)
  @Output('string')
  admin(input: SecuredIdDto): string {
    return input.id;
  }
}
