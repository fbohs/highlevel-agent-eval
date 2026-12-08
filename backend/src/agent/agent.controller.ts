import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Logger,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  AgentRunResult,
  AgentService,
  AgentStreamEvent,
  RunAbortedError,
} from './agent.service.js';
// A type in a decorated signature has to be a type-only import.
import type { SseResponse } from '../common/sse.js';
import { openSseStream } from '../common/sse.js';
import { RunAgentDto } from './dto/run-agent.dto.js';
import { AgentMemorySummary, agentMemoryCatalogue } from './memory.js';
import { AgentModelSummary, agentModelCatalogue } from './models.js';
import {
  RunStore,
  StoredRun,
  StoredRunIndexEntry,
  toStoredRequest,
} from './run.store.js';
import { AgentSkillSummary, agentSkillCatalogue } from './skills.js';
import { AgentToolSummary, agentToolCatalogue } from './tools/order-tools.js';

type Failure = { type: 'run.failed'; statusCode: number; message: string };

type StreamFrame =
  | AgentStreamEvent
  | { type: 'run.completed'; data: AgentRunResult }
  | Failure;

@Controller('agent')
export class AgentController {
  private readonly logger = new Logger(AgentController.name);

  constructor(
    private readonly agentService: AgentService,
    private readonly runStore: RunStore,
  ) {}

  @Get('models')
  models(): { data: AgentModelSummary[] } {
    return { data: agentModelCatalogue() };
  }

  @Get('tools')
  tools(): { data: AgentToolSummary[] } {
    return { data: agentToolCatalogue() };
  }

  @Get('skills')
  skills(): { data: AgentSkillSummary[] } {
    return { data: agentSkillCatalogue() };
  }

  @Get('memories')
  memories(): { data: AgentMemorySummary[] } {
    return { data: agentMemoryCatalogue() };
  }

  // Runs driven from here are recorded; runs driven by a suite are not, since
  // the suite stores them itself.
  @Get('runs')
  runs(): { data: StoredRunIndexEntry[] } {
    return { data: this.runStore.list() };
  }

  @Get('runs/:id')
  storedRun(@Param('id', ParseUUIDPipe) id: string): { data: StoredRun } {
    const run = this.runStore.load(id);
    if (!run) throw new NotFoundException(`no run ${id}`);

    return { data: run };
  }

  @Post('run')
  @HttpCode(HttpStatus.OK)
  async run(@Body() dto: RunAgentDto): Promise<{ data: AgentRunResult }> {
    try {
      const data = await this.agentService.run(dto);
      this.record(dto, data, null);

      return { data };
    } catch (error) {
      this.record(dto, null, error);
      throw error;
    }
  }

  // Same contract as `run`, delivered incrementally. The body is validated
  // before any header is sent, so a bad request is still a plain 400; once the
  // stream is open the status is committed and failures arrive as `run.failed`.
  @Post('run/stream')
  // Nest defaults a POST to 201, which it writes before this handler runs.
  @HttpCode(HttpStatus.OK)
  async stream(@Body() dto: RunAgentDto, @Res() res: SseResponse) {
    const stream = openSseStream(res);
    const send = (frame: StreamFrame) => stream.send(frame);

    try {
      const data = await this.agentService.run(dto, {
        signal: stream.gone,
        onEvent: send,
      });
      send({ type: 'run.completed', data });
      this.record(dto, data, null);
    } catch (error) {
      if (!(error instanceof RunAbortedError)) send(this.toFailure(error));
      this.record(dto, null, error);
    } finally {
      stream.close();
    }
  }

  // An abandoned run is not recorded: the caller left, and a cancelled run is
  // not evidence about anything. Every other failure is — a refused bridge run
  // and a gateway timeout are exactly the outcomes worth being able to look at
  // again.
  //
  // The stored id is the agent's own run id where the run got far enough to
  // have one, so a record lines up with the log lines and the MCP trajectory
  // written under it. A failure before that point gets a fresh id.
  private record(
    dto: RunAgentDto,
    result: AgentRunResult | null,
    error: unknown,
  ): void {
    if (error instanceof RunAbortedError) return;

    const failure = error === null ? null : this.toFailure(error);

    this.runStore.save({
      id: result?.runId ?? runIdOf(error) ?? randomUUID(),
      createdAt: result?.createdAt ?? new Date().toISOString(),
      request: toStoredRequest(dto),
      result,
      error:
        failure === null
          ? null
          : { statusCode: failure.statusCode, message: failure.message },
    });
  }

  private toFailure(error: unknown): Failure {
    if (error instanceof HttpException) {
      const body = error.getResponse();
      const message =
        typeof body === 'string'
          ? body
          : ((body as { message?: string }).message ?? error.message);

      return { type: 'run.failed', statusCode: error.getStatus(), message };
    }

    this.logger.error(error);
    return {
      type: 'run.failed',
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'The run failed unexpectedly.',
    };
  }
}

// AgentService puts the run id in the body of every failure it raises once the
// run has one.
function runIdOf(error: unknown): string | null {
  if (!(error instanceof HttpException)) return null;

  const body = error.getResponse();
  if (typeof body === 'string') return null;

  const { runId } = body as { runId?: unknown };
  return typeof runId === 'string' ? runId : null;
}
