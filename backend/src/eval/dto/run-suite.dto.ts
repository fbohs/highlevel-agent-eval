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
import { AGENT_SKILL_IDS } from '../../agent/skills.js';
import { EVAL_CONFIG_IDS } from '../configs.js';
import { EVAL_TASK_IDS } from '../tasks.js';

// One, because repeats cannot sharpen the comparison. Each task is won by
// whichever arm passed it more often, and the smallest p the sign test can
// produce is 2^(1-m) for `m` differing *tasks* — repeating a task only steadies
// its own outcome against an unlucky sample. Paying N times the tokens for no
// resolution is not a default worth having.
export const DEFAULT_REPEATS = 1;
// Runs are sequential — the MCP tool selection is a single slot — so repeats
// are the main driver of how long a suite takes. Five configurations over
// eighteen tasks at ten repeats is 900 runs.
export const MAX_REPEATS = 10;

export class RunSuiteDto {
  // Omit for every configuration. Unlike a tool selection, an empty list has
  // no meaning, so it is rejected rather than treated as "none".
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(EVAL_CONFIG_IDS, { each: true })
  configs?: string[];

  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsIn(EVAL_TASK_IDS, { each: true })
  tasks?: string[];

  // Narrows what a skills-on arm exposes; arms with no skills stay off either
  // way. Omit for every skill. Unlike `configs` and `tasks` an empty list is
  // meaningful — it runs every arm with no skill at all, which is the quickest
  // way to see what the skill was worth.
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(AGENT_SKILL_IDS, { each: true })
  skills?: string[];

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_REPEATS)
  repeats?: number;
}
