import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { RunAgentDto } from './dto/run-agent.dto.js';

export interface AgentRunResult {
  output: string;
  runId: string;
  createdAt: string;
}

@Injectable()
export class AgentService {
  // Stubbed until a real agent is wired in; this is the only seam that changes.
  run(_dto: RunAgentDto): AgentRunResult {
    return {
      output: 'Success',
      runId: randomUUID(),
      createdAt: new Date().toISOString(),
    };
  }
}
