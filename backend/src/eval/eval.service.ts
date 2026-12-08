import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AgentService, RunAbortedError } from '../agent/agent.service.js';
import { describeHttpError } from '../common/http-error.js';
import { AGENT_MODEL_IDS } from '../agent/models.js';
import { AGENT_TOOL_IDS } from '../agent/tools/order-tools.js';
import { buildEvalConfigs, EvalConfig } from './configs.js';
import { DEFAULT_REPEATS, RunSuiteDto } from './dto/run-suite.dto.js';
import { scoreRun } from './score.js';
import { SuiteSummary, summarise } from './stats.js';
import { Suite, SuiteIndexEntry, SuiteRun } from './suite.js';
import { SuiteStore } from './suite.store.js';
import { EVAL_TASK_IDS, EVAL_TASKS, EvalTask, findEvalTask } from './tasks.js';

export interface ScoredSuite {
  suite: Suite;
  summary: SuiteSummary;
}

export type SuiteStreamEvent =
  | { type: 'suite.started'; suite: Suite }
  | { type: 'run.scored'; run: SuiteRun; completed: number; total: number }
  | ({ type: 'suite.completed' } & ScoredSuite);

export interface RunSuiteOptions {
  onEvent?: (event: SuiteStreamEvent) => void;
  signal?: AbortSignal;
}

@Injectable()
export class EvalService {
  private readonly logger = new Logger(EvalService.name);

  constructor(
    private readonly agent: AgentService,
    private readonly store: SuiteStore,
  ) {}

  async runSuite(
    dto: RunSuiteDto,
    options: RunSuiteOptions = {},
  ): Promise<ScoredSuite> {
    // One arm per model, every arm sharing the request's tools, skills and
    // memory. The omission rules are RunAgentDto's: no tools named means every
    // tool, no skills or memories named means none.
    const configs = buildEvalConfigs(
      dto.models ?? AGENT_MODEL_IDS,
      dto.tools ?? AGENT_TOOL_IDS,
      dto.skills ?? [],
      dto.memories ?? [],
    );
    const tasks = this.resolveTasks(dto.tasks);
    const repeats = dto.repeats ?? DEFAULT_REPEATS;

    const suite: Suite = {
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      completedAt: null,
      configs,
      configIds: configs.map((config) => config.id),
      taskIds: tasks.map((task) => task.id),
      repeats,
      total: configs.length * tasks.length * repeats,
      runs: [],
    };

    this.store.save(suite);
    options.onEvent?.({ type: 'suite.started', suite });
    this.logger.log(`suite ${suite.id} started: ${suite.total} runs`);

    for (const { config, task, rep } of plan(configs, tasks, repeats)) {
      if (options.signal?.aborted) break;

      let run: SuiteRun;
      try {
        run = await this.scoreOne(config, task, rep, options.signal);
      } catch (error) {
        // Only an abort reaches here: everything else became an `error` run.
        if (error instanceof RunAbortedError) break;
        throw error;
      }

      suite.runs.push(run);
      // Saved per run, so an abandoned suite keeps everything it finished.
      this.store.save(suite);
      options.onEvent?.({
        type: 'run.scored',
        run,
        completed: suite.runs.length,
        total: suite.total,
      });
    }

    suite.completedAt = new Date().toISOString();
    this.store.save(suite);

    const summary = summarise(suite);
    this.logger.log(
      `suite ${suite.id} finished: ${suite.runs.length}/${suite.total} runs`,
    );
    options.onEvent?.({ type: 'suite.completed', suite, summary });

    return { suite, summary };
  }

  load(id: string): ScoredSuite | null {
    const suite = this.store.load(id);
    return suite ? { suite, summary: summarise(suite) } : null;
  }

  list(): SuiteIndexEntry[] {
    return this.store.list();
  }

  // An upstream fault is recorded, never scored: a bridged run, a timeout or a
  // 502 says something about the harness, not about the configuration, and
  // counting it as a failure would quietly penalise whichever configuration
  // happened to be running when the harness misbehaved.
  private async scoreOne(
    config: EvalConfig,
    task: EvalTask,
    rep: number,
    signal: AbortSignal | undefined,
  ): Promise<SuiteRun> {
    const identity = { configId: config.id, taskId: task.id, rep };

    try {
      const result = await this.agent.run(
        {
          input: task.input,
          model: config.model,
          tools: [...config.tools],
          skills: [...config.skills],
          memories: [...config.memories],
        },
        { signal },
      );

      const { pass, checks } = scoreRun(task, result);

      return {
        ...identity,
        status: pass ? 'passed' : 'failed',
        checks,
        error: null,
        result,
      };
    } catch (error) {
      if (error instanceof RunAbortedError) throw error;

      const described = describeHttpError(error);
      if (!described) this.logger.error(error);

      return {
        ...identity,
        status: 'error',
        checks: [],
        error: described ?? {
          statusCode: 500,
          message: 'The run failed unexpectedly.',
        },
        result: null,
      };
    }
  }

  private resolveTasks(ids: string[] | undefined): EvalTask[] {
    if (!ids) return [...EVAL_TASKS];

    return ids.map((id) => {
      const task = findEvalTask(id);
      if (!task) {
        throw new BadRequestException(
          `tasks must be a subset of: ${EVAL_TASK_IDS.join(', ')}`,
        );
      }

      return task;
    });
  }
}

// Repeats outermost: a suite abandoned part way still holds a complete pass
// over every task for every configuration, which is what the paired comparison
// needs. Configurations innermost keeps their runs on a task close together in
// time, so a slow moment on the shared harness hits all of them alike.
function* plan(
  configs: readonly EvalConfig[],
  tasks: readonly EvalTask[],
  repeats: number,
): Generator<{ config: EvalConfig; task: EvalTask; rep: number }> {
  for (let rep = 1; rep <= repeats; rep += 1) {
    for (const task of tasks) {
      for (const config of configs) {
        yield { config, task, rep };
      }
    }
  }
}
