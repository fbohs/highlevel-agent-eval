import { Module } from '@nestjs/common';
import { AgentController } from './agent.controller.js';
import { AgentService } from './agent.service.js';
import { hermesClientProvider } from './hermes.provider.js';

@Module({
  controllers: [AgentController],
  providers: [AgentService, hermesClientProvider],
})
export class AgentModule {}
