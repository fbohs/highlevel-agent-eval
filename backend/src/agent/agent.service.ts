import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { RunAgentDto } from './dto/run-agent.dto.js';
import {
  HermesRunFailure,
  HermesRunsClient,
  HermesStreamEvent,
  HermesToolEvent,
} from './hermes-runs.js';
import { HERMES_CLIENT } from './hermes.provider.js';
import {
  AGENT_MEMORY_IDS,
  HermesMemoryTarget,
  defaultMemoryDir,
  publishMemory,
} from './memory.js';
import {
  AGENT_MODEL_IDS,
  AgentModel,
  DEFAULT_AGENT_MODEL,
  findAgentModel,
} from './models.js';
import {
  AGENT_SKILL_IDS,
  HermesConfigTarget,
  defaultSkillsDir,
  publishSkills,
  skillWritesIn,
} from './skills.js';
import {
  AGENT_TOOL_IDS,
  ToolCall,
  bridgeToolsIn,
  isEvalTool,
  normalizeToolName,
  publishSelection,
  readToolCalls,
  toolsSystemPrompt,
} from './tools/order-tools.js';

export interface ToolEvent {
  tool: string;
  builtIn: boolean;
  durationMs: number;
  isError: boolean;
}

export interface AgentRunResult {
  output: string;
  model: string;
  toolsSelected: string[];
  skillsSelected: string[];
  memoriesSelected: string[];
  // Every tool the run called, in order, with our MCP tools reduced to their
  // catalogue id. A task's `mustUse` matches on the ids; `noTools` fails on any
  // entry at all, built-ins included.
  toolsCalled: string[];
  toolEvents: ToolEvent[];
  // Our tools only, with the arguments and results the MCP server saw. The
  // event stream reports names but leaves previews empty for MCP tools.
  evalToolCalls: ToolCall[];
  runId: string;
  hermesRunId: string;
  createdAt: string;
  latencyMs: number;
  usage: { promptTokens: number; completionTokens: number } | null;
}

// Progress for a run in flight. The terminal outcome is not here: the caller
// already gets it as the resolved result or the thrown exception.
export type AgentStreamEvent =
  | {
      type: 'run.started';
      runId: string;
      model: string;
      toolsSelected: string[];
      skillsSelected: string[];
      memoriesSelected: string[];
    }
  | { type: 'output.delta'; text: string }
  | { type: 'tool.started'; tool: string; builtIn: boolean }
  | ({ type: 'tool.completed' } & ToolEvent);

export interface AgentRunOptions {
  onEvent?: (event: AgentStreamEvent) => void;
  // Aborts the upstream run when the caller goes away, so a cancelled request
  // stops burning tokens instead of running to the deadline.
  signal?: AbortSignal;
}

// Raised when `signal` fires, to separate a caller that left from a genuine
// upstream failure. Nothing is listening, so there is no status to map it to.
export class RunAbortedError extends Error {}

// The four axes of a configuration, resolved from the request before it queues.
interface Selection {
  model: AgentModel;
  tools: string[];
  skills: string[];
  memories: string[];
}

// Hermes owns the step loop and the tool executions, so one run covers the
// whole task. The only budget left on this side is wall clock.
const DEADLINE_MS = 300_000;

@Injectable()
export class AgentService {
  private readonly logger = new Logger(AgentService.name);
  private readonly provider: string;
  private readonly stateDir: string;
  private readonly hermesConfig: HermesConfigTarget;
  private readonly hermesMemory: HermesMemoryTarget;
  private tail: Promise<void> = Promise.resolve();

  constructor(
    @Inject(HERMES_CLIENT) private readonly client: HermesRunsClient,
    config: ConfigService,
  ) {
    this.provider = config.getOrThrow<string>('HERMES_PROVIDER');
    this.stateDir = config.getOrThrow<string>('EVAL_TOOLS_STATE_DIR');
    const configPath = config.getOrThrow<string>('HERMES_CONFIG_PATH');
    this.hermesConfig = {
      configPath,
      skillsDir: defaultSkillsDir(configPath),
    };
    // Neither directory is relocatable, so both are derived from the config
    // path rather than configured separately.
    this.hermesMemory = { memoryDir: defaultMemoryDir(configPath) };
  }

  async run(
    dto: RunAgentDto,
    options: AgentRunOptions = {},
  ): Promise<AgentRunResult> {
    // Validated before queueing, so a bad request is still rejected
    // immediately rather than waiting behind a suite.
    const selection: Selection = {
      model: this.resolveModel(dto.model),
      tools: this.resolveTools(dto.tools),
      skills: this.resolveSkills(dto.skills),
      memories: this.resolveMemories(dto.memories),
    };

    return this.serialise(() => this.runExclusive(dto, selection, options));
  }

  // selection.json holds one selection at a time and the MCP server reads it
  // at the moment a tool is called, so two runs in flight would scope each
  // other's tools — silently, and with a plausible-looking answer either way.
  // The skills and memory axes are enforced the same way, by writing the
  // harness' own config and memory store before the run, so they need the same
  // single writer. A suite drives dozens of runs through here while the
  // single-run UI stays live, so the guard belongs on this side rather than in
  // each caller.
  private serialise<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.tail.then(work, work);
    this.tail = mine.then(
      () => undefined,
      () => undefined,
    );

    return mine;
  }

  private async runExclusive(
    dto: RunAgentDto,
    selection: Selection,
    options: AgentRunOptions,
  ): Promise<AgentRunResult> {
    // The caller may have left while this run sat in the queue.
    if (options.signal?.aborted) {
      throw new RunAbortedError('the caller disconnected');
    }

    const { model, tools, skills, memories } = selection;
    const runId = randomUUID();
    const deadline = AbortSignal.timeout(DEADLINE_MS);
    const startedAt = Date.now();

    // All three must land before the run starts: the MCP server reads the
    // selection when a tool is called, and Hermes reads its own config and
    // loads the memory store when the turn begins — the memory snapshot is
    // frozen at load, so a later write would not reach this run. None of them
    // needs a gateway restart; only MCP server registration is startup-only.
    publishSelection(this.stateDir, runId, tools);
    publishSkills(this.hermesConfig, skills);
    publishMemory(this.hermesMemory, memories);

    options.onEvent?.({
      type: 'run.started',
      runId,
      model: model.id,
      toolsSelected: tools,
      skillsSelected: skills,
      memoriesSelected: memories,
    });

    const run = await this.execute(dto, selection, deadline, runId, options);

    if (!run.output) {
      this.log('empty', runId, model);
      throw new BadGatewayException({
        message: 'Hermes returned no answer.',
        runId,
      });
    }

    const toolEvents = run.toolEvents.map(toToolEvent);
    const toolsCalled = toolEvents.map((event) => event.tool);

    // Refuse the run rather than score it: the bridge changes what the model
    // was asked to do, and the wrong name is the only visible symptom.
    const bridged = bridgeToolsIn(toolsCalled);
    if (bridged.length) {
      this.log(`unscorable via [${bridged.join(',')}]`, runId, model);
      throw new BadGatewayException({
        message:
          'Hermes served this run through its tool_search bridge, so the run is not comparable. Set tools.tool_search.enabled to "off" in ~/.hermes/config.yaml.',
        bridgeTools: bridged,
        runId,
      });
    }

    // A created skill lands in ~/.hermes/skills, where every later skills-on
    // run would find it in its index. Hermes' `skills` toolset is indivisible,
    // so the tool cannot be withheld; refusing the run is the only guard.
    const skillWrites = skillWritesIn(toolsCalled);
    if (skillWrites.length) {
      this.log(`unscorable via [${skillWrites.join(',')}]`, runId, model);
      throw new BadGatewayException({
        message:
          'The agent called skill_manage, so this run may have written a skill to ~/.hermes/skills that later runs would inherit. The run is not comparable and was discarded; remove any skill the agent created.',
        skillWriteTools: skillWrites,
        runId,
      });
    }

    this.log(`completed tools=[${toolsCalled.join(',')}]`, runId, model);

    return {
      output: run.output,
      model: model.id,
      toolsSelected: tools,
      skillsSelected: skills,
      memoriesSelected: memories,
      toolsCalled,
      toolEvents,
      evalToolCalls: readToolCalls(this.stateDir, runId),
      runId,
      hermesRunId: run.hermesRunId,
      createdAt: new Date().toISOString(),
      latencyMs: Date.now() - startedAt,
      usage: run.usage,
    };
  }

  private resolveModel(id: string | undefined): AgentModel {
    if (!id) return DEFAULT_AGENT_MODEL;

    const model = findAgentModel(id);
    // The DTO already rejects unknown ids; this guards non-HTTP callers.
    if (!model) {
      throw new BadRequestException(
        `model must be one of: ${AGENT_MODEL_IDS.join(', ')}`,
      );
    }

    return model;
  }

  // Omitting tools means every tool is available; an empty array means none,
  // which is what a no-tool task needs.
  private resolveTools(ids: string[] | undefined): string[] {
    if (!ids) return [...AGENT_TOOL_IDS];

    const unknown = ids.filter((id) => !AGENT_TOOL_IDS.includes(id));
    if (unknown.length) {
      throw new BadRequestException(
        `tools must be a subset of: ${AGENT_TOOL_IDS.join(', ')}`,
      );
    }

    return [...new Set(ids)];
  }

  // Omitting skills means none, the inverse of `tools`: the skills toolset
  // changes the system prompt Hermes injects, so an unasked-for run has to get
  // the behaviour it had before this axis existed.
  private resolveSkills(ids: string[] | undefined): string[] {
    if (!ids) return [];

    const unknown = ids.filter((id) => !AGENT_SKILL_IDS.includes(id));
    if (unknown.length) {
      throw new BadRequestException(
        `skills must be a subset of: ${AGENT_SKILL_IDS.join(', ')}`,
      );
    }

    return [...new Set(ids)];
  }

  // Omitting memories means none, for a stronger reason than skills: whatever
  // is in ~/.hermes/memories/{MEMORY,USER}.md is injected into every run
  // whether or not the memory toolset is enabled, so an unasked-for run has to
  // be pinned to no memory rather than left to inherit the host's.
  private resolveMemories(ids: string[] | undefined): string[] {
    if (!ids) return [];

    const unknown = ids.filter((id) => !AGENT_MEMORY_IDS.includes(id));
    if (unknown.length) {
      throw new BadRequestException(
        `memories must be a subset of: ${AGENT_MEMORY_IDS.join(', ')}`,
      );
    }

    return [...new Set(ids)];
  }

  private async execute(
    dto: RunAgentDto,
    selection: Selection,
    deadline: AbortSignal,
    runId: string,
    options: AgentRunOptions,
  ) {
    const { model, tools, skills } = selection;
    const { onEvent, signal } = options;

    try {
      return await this.client.run({
        model: model.id,
        provider: this.provider,
        // The memory selection is deliberately absent: Hermes injects the
        // store's contents itself, so a memory-on arm needs no prompt text and
        // the two arms of a memory comparison differ in the memory block
        // alone. Skills needed a line because nothing told the model to look.
        instructions: toolsSystemPrompt(tools, skills),
        input: dto.input,
        signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
        onEvent: onEvent && ((event) => onEvent(toStreamEvent(event))),
      });
    } catch (error) {
      // Checked before the deadline: a caller that left is not a failure.
      if (signal?.aborted) {
        this.log('abandoned (caller gone)', runId, model);
        throw new RunAbortedError('the caller disconnected');
      }

      if (deadline.aborted) {
        this.log('abandoned (deadline)', runId, model);
        throw new GatewayTimeoutException({
          message: 'Hermes did not finish before the deadline.',
          runId,
        });
      }

      const detail =
        error instanceof HermesRunFailure
          ? error.message
          : error instanceof Error
            ? error.message
            : String(error);

      this.logger.error(`run ${runId} failed upstream: ${detail}`);
      throw new BadGatewayException({
        message: 'Hermes could not complete the run.',
        detail,
        runId,
      });
    }
  }

  private log(outcome: string, runId: string, model: AgentModel) {
    this.logger.log(`run ${runId} ${outcome} model=${model.id}`);
  }
}

function toStreamEvent(event: HermesStreamEvent): AgentStreamEvent {
  if (event.type === 'delta') {
    return { type: 'output.delta', text: event.text };
  }

  if (event.type === 'tool.started') {
    return {
      type: 'tool.started',
      tool: normalizeToolName(event.tool),
      builtIn: !isEvalTool(event.tool),
    };
  }

  return { type: 'tool.completed', ...toToolEvent(event) };
}

function toToolEvent(event: HermesToolEvent): ToolEvent {
  return {
    tool: normalizeToolName(event.tool),
    builtIn: !isEvalTool(event.tool),
    durationMs: event.durationMs,
    isError: event.isError,
  };
}
