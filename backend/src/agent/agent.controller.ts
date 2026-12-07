import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Logger,
  Post,
  Res,
} from '@nestjs/common';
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
import { AgentSkillSummary, agentSkillCatalogue } from './skills.js';
import { AgentToolSummary, agentToolCatalogue } from './tools/order-tools.js';

type StreamFrame =
  | AgentStreamEvent
  | { type: 'run.completed'; data: AgentRunResult }
  | { type: 'run.failed'; statusCode: number; message: string };

@Controller('agent')
export class AgentController {
  private readonly logger = new Logger(AgentController.name);

  constructor(private readonly agentService: AgentService) {}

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

  @Post('run')
  @HttpCode(HttpStatus.OK)
  async run(@Body() dto: RunAgentDto): Promise<{ data: AgentRunResult }> {
    return { data: await this.agentService.run(dto) };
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
    } catch (error) {
      if (!(error instanceof RunAbortedError)) send(this.toFailure(error));
    } finally {
      stream.close();
    }
  }

  private toFailure(error: unknown): StreamFrame {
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
