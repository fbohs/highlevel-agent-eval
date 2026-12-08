import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  Max,
  Min,
} from 'class-validator';
import { AGENT_MEMORY_IDS } from '../../agent/memory.js';
import { AGENT_MODEL_IDS } from '../../agent/models.js';
import { AGENT_SKILL_IDS } from '../../agent/skills.js';
import { AGENT_TOOL_IDS } from '../../agent/tools/order-tools.js';
import { EVAL_TASK_IDS } from '../tasks.js';

// One, because repeats cannot sharpen the comparison. Each task is won by
// whichever arm passed it more often, and the smallest p the sign test can
// produce is 2^(1-m) for `m` differing *tasks* — repeating a task only steadies
// its own outcome against an unlucky sample. Paying N times the tokens for no
// resolution is not a default worth having.
export const DEFAULT_REPEATS = 1;
// Runs are sequential — the MCP tool selection is a single slot — so repeats
// are the main driver of how long a suite takes. Three models over twenty-four
// tasks at ten repeats is 720 runs.
export const MAX_REPEATS = 10;

// The axes mirror RunAgentDto exactly, including which omissions mean what,
// because a suite arm is a single run with one field swapped. The difference
// is `models`: a suite runs one arm per model named here, and the other three
// selections are shared by every arm.
export class RunSuiteDto {
  // Omit for every model. Unlike a tool selection, an empty list has no
  // meaning, so it is rejected rather than treated as "none".
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(AGENT_MODEL_IDS, { each: true })
  models?: string[];

  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(EVAL_TASK_IDS, { each: true })
  tasks?: string[];

  // Omit for every tool, as RunAgentDto does. An empty list is meaningful: it
  // runs every arm with no tool at all.
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(AGENT_TOOL_IDS, { each: true })
  tools?: string[];

  // The inverse of `tools`, again matching RunAgentDto: omitting this means no
  // skills, because turning the skills toolset on rewrites a key in the host's
  // Hermes config and a suite should not do that unasked.
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(AGENT_SKILL_IDS, { each: true })
  skills?: string[];

  // Omitting this means no memory, and that is a correction rather than a
  // convention: Hermes injects MEMORY.md into every run regardless of the
  // toolset, so an unasked-for suite is pinned to none instead of inheriting
  // whatever the host has saved.
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(AGENT_MEMORY_IDS, { each: true })
  memories?: string[];

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_REPEATS)
  repeats?: number;
}
