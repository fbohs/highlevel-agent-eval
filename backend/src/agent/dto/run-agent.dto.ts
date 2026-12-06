import {
  ArrayUnique,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { AGENT_MODEL_IDS } from '../models.js';
import { AGENT_TOOL_IDS } from '../tools/order-tools.js';

// Prompt, model and tool selection are the only caller-controlled inputs;
// skills and memory stay backend-owned. The input is bounded here so no
// request can widen the upstream cost of a run.
const MAX_INPUT_LENGTH = 8_000;

export class RunAgentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_INPUT_LENGTH)
  input!: string;

  @IsOptional()
  @IsIn(AGENT_MODEL_IDS)
  model?: string;

  // Omit for every tool; send [] for a run that must not use any.
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(AGENT_TOOL_IDS, { each: true })
  tools?: string[];
}
