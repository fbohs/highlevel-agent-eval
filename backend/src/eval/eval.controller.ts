import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
} from '@nestjs/common';
import { describeHttpError } from '../common/http-error.js';
import type { SseResponse } from '../common/sse.js';
import { openSseStream } from '../common/sse.js';
import { EvalConfigSummary, evalConfigCatalogue } from './configs.js';
import { RunSuiteDto } from './dto/run-suite.dto.js';
import { EvalService, ScoredSuite, SuiteStreamEvent } from './eval.service.js';
import { SuiteIndexEntry } from './suite.js';
import { EvalTaskSummary, evalTaskCatalogue } from './tasks.js';

type StreamFrame =
  | SuiteStreamEvent
  | { type: 'suite.failed'; statusCode: number; message: string };

@Controller('eval')
export class EvalController {
  private readonly logger = new Logger(EvalController.name);

  constructor(private readonly evalService: EvalService) {}

  @Get('tasks')
  tasks(): { data: EvalTaskSummary[] } {
    return { data: evalTaskCatalogue() };
  }

  @Get('configs')
  configs(): { data: EvalConfigSummary[] } {
    return { data: evalConfigCatalogue() };
  }

  @Get('suites')
  suites(): { data: SuiteIndexEntry[] } {
    return { data: this.evalService.list() };
  }

  @Get('suites/:id')
  suite(@Param('id', ParseUUIDPipe) id: string): { data: ScoredSuite } {
    const scored = this.evalService.load(id);
    if (!scored) throw new NotFoundException(`no suite ${id}`);

    return { data: scored };
  }

  // A suite is dozens of sequential runs and takes minutes, so there is no
  // non-streaming variant: the result has to be watchable while it builds.
  @Post('suites/stream')
  // Nest defaults a POST to 201, which it writes before this handler runs.
  @HttpCode(HttpStatus.OK)
  async stream(@Body() dto: RunSuiteDto, @Res() res: SseResponse) {
    const stream = openSseStream(res);

    try {
      await this.evalService.runSuite(dto, {
        signal: stream.gone,
        onEvent: (event) => stream.send(event satisfies StreamFrame),
      });
    } catch (error) {
      // The client leaving is not a failure, and nothing is listening for it.
      if (!stream.gone.aborted) stream.send(this.toFailure(error));
    } finally {
      stream.close();
    }
  }

  private toFailure(error: unknown): StreamFrame {
    const described = describeHttpError(error);
    if (described) return { type: 'suite.failed', ...described };

    this.logger.error(error);
    return {
      type: 'suite.failed',
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'The suite failed unexpectedly.',
    };
  }
}
