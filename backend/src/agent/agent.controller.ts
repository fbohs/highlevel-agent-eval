import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { AgentRunResult, AgentService } from './agent.service.js';
import { RunAgentDto } from './dto/run-agent.dto.js';

@Controller('agent')
export class AgentController {
  constructor(private readonly agentService: AgentService) {}

  @Post('run')
  @HttpCode(HttpStatus.OK)
  run(@Body() dto: RunAgentDto): { data: AgentRunResult } {
    return { data: this.agentService.run(dto) };
  }
}
