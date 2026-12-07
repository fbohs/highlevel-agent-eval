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
import { EVAL_CONFIG_IDS } from '../configs.js';
import { EVAL_TASK_IDS } from '../tasks.js';

export const DEFAULT_REPEATS = 3;
// Runs are sequential — the MCP tool selection is a single slot — so repeats
// are the main driver of how long a suite takes. Three configurations over ten
// tasks at ten repeats is already 300 runs.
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

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_REPEATS)
  repeats?: number;
}
