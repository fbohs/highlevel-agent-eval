import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AgentModule } from './agent/agent.module.js';
import { EvalModule } from './eval/eval.module.js';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true }), AgentModule, EvalModule],
})
export class AppModule {}
