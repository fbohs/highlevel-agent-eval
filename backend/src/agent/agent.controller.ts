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
import { RunAgentDto } from './dto/run-agent.dto.js';
import { AgentModelSummary, agentModelCatalogue } from './models.js';
import { AgentToolSummary, agentToolCatalogue } from './tools/order-tools.js';

type StreamFrame =
  | AgentStreamEvent
  | { type: 'run.completed'; data: AgentRunResult }
  | { type: 'run.failed'; statusCode: number; message: string };

// Only the response members this handler touches, so the backend keeps no
// dependency on express types.
interface SseResponse {
  setHeader(name: string, value: string): void;
  flushHeaders(): void;
  write(chunk: string): boolean;
  end(): void;
  on(event: 'close', listener: () => void): void;
  readonly writableEnded: boolean;
}

// Idle comment frames keep intermediaries from timing out a run that is
// thinking rather than emitting. Hermes keepalives are not forwarded.
const KEEPALIVE_MS = 15_000;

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
    res.setHeader('content-type', 'text/event-stream');
    // `no-transform` stops a proxy compressing — and therefore buffering — us.
    res.setHeader('cache-control', 'no-cache, no-transform');
    res.setHeader('connection', 'keep-alive');
    // nginx buffers proxied responses by default, which defeats the stream.
    res.setHeader('x-accel-buffering', 'no');
    res.flushHeaders();

    const gone = new AbortController();
    res.on('close', () => gone.abort());

    const keepalive = setInterval(() => {
      if (!res.writableEnded) res.write(': keepalive\n\n');
    }, KEEPALIVE_MS);

    const send = (frame: StreamFrame) => {
      if (!res.writableEnded) res.write(`data: ${JSON.stringify(frame)}\n\n`);
    };

    try {
      const data = await this.agentService.run(dto, {
        signal: gone.signal,
        onEvent: send,
      });
      send({ type: 'run.completed', data });
    } catch (error) {
      if (!(error instanceof RunAbortedError)) send(this.toFailure(error));
    } finally {
      clearInterval(keepalive);
      if (!res.writableEnded) res.end();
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
