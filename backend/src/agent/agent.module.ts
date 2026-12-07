import { Module } from '@nestjs/common';
import { AgentController } from './agent.controller.js';
import { AgentService } from './agent.service.js';
import { hermesClientProvider } from './hermes.provider.js';
import { RunStore } from './run.store.js';

@Module({
  controllers: [AgentController],
  providers: [AgentService, RunStore, hermesClientProvider],
  // The suite runner drives runs through the same service, so the one-run-at-
  // a-time guard inside it covers both callers.
  exports: [AgentService],
})
export class AgentModule {}
