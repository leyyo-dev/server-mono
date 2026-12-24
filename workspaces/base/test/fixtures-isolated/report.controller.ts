import {
  asl,
  Field,
  Fqn,
  Input,
  Isolated,
  isolated,
  Lazy,
  logger,
  NotFoundError,
  Output,
} from '@leyyo/core';
import { Get, Path } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';

/** The input of the report route. */
export class ReportIdDto {
  @Path()
  @Field('leyyo.core.PlainText')
  id!: string;
}

/** What the isolated route answers: what its worker saw of the call. */
export class ReportSeenDto {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('boolean')
  isWorker!: boolean;
  @Field('leyyo.core.PlainText')
  correlationId!: string;
}

const log = logger.named('server-test.IsolatedReportController');

/** A controller whose every call runs in a worker of its own. */
@Fqn('server-test.IsolatedReportController')
@Lazy()
@Isolated()
@Controller({ path: '/reports' })
export class IsolatedReportController {
  /** What the worker saw. */
  @Get('/:id')
  @Input(ReportIdDto)
  @Output(ReportSeenDto)
  one(input: ReportIdDto): ReportSeenDto {
    if (input.id === 'missing') {
      throw new NotFoundError({ entity: 'report', id: input.id });
    }
    return Object.assign(new ReportSeenDto(), {
      id: input.id,
      isWorker: isolated.isWorker,
      correlationId: asl.correlationId ?? '',
    });
  }

  /** Waits for the abort of its call. */
  @Get('/slow/wait')
  @Output('string')
  async wait(): Promise<string> {
    const signal = isolated.signal;
    await new Promise<void>((resolve) => {
      signal?.addEventListener('abort', () => {
        log.info('wait aborted');
        resolve();
      });
      log.info('wait listens');
    });
    return 'aborted';
  }
}
