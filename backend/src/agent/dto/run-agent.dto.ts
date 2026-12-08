import {
  ArrayUnique,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { AGENT_MEMORY_IDS } from '../memory.js';
import { AGENT_MODEL_IDS } from '../models.js';
import { AGENT_SKILL_IDS } from '../skills.js';
import { AGENT_TOOL_IDS } from '../tools/order-tools.js';

// Prompt, model, tool, skill and memory selection are the only
// caller-controlled inputs, and each selection names catalogue ids rather than
// carrying content: a request cannot write arbitrary text into the harness'
// memory store. The input is bounded here so no request can widen the upstream
// cost of a run.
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

  // Unlike `tools`, omitting this means *no* skills: enabling the skills
  // toolset changes the system prompt Hermes injects, so defaulting it on
  // would silently alter every run that does not ask for it.
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(AGENT_SKILL_IDS, { each: true })
  skills?: string[];

  // Omitting this means *no* memory, and unlike `skills` that is a correction
  // rather than a convention: Hermes injects MEMORY.md and USER.md into every
  // run regardless of the toolset, so a run that does not ask for memory is
  // pinned to none instead of inheriting whatever the host has.
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(AGENT_MEMORY_IDS, { each: true })
  memories?: string[];
}
