import { Module } from '@nestjs/common';
import { AgentModule } from '../agent/agent.module.js';
import { EvalController } from './eval.controller.js';
import { EvalService } from './eval.service.js';
import { SuiteStore } from './suite.store.js';

@Module({
  imports: [AgentModule],
  controllers: [EvalController],
  providers: [EvalService, SuiteStore],
})
export class EvalModule {}
