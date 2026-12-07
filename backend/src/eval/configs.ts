import { BadRequestException } from '@nestjs/common';
import { AGENT_MEMORY_IDS } from '../agent/memory.js';
import { AGENT_MODEL_IDS, findAgentModel } from '../agent/models.js';
import { AGENT_SKILL_IDS } from '../agent/skills.js';
import { AGENT_TOOL_IDS } from '../agent/tools/order-tools.js';

export interface EvalConfig {
  id: string;
  label: string;
  model: string;
  tools: readonly string[];
  skills: readonly string[];
  memories: readonly string[];
}

// A configuration is the unit of comparison, and the model is the only thing
// that varies between the arms of one suite: tools, skills and memory are
// chosen once and given to every arm, so a head-to-head differs in exactly one
// thing and the paired sign test has something it can attribute.
//
// The consequence is that a suite compares models and nothing else. Asking
// what a skill or a memory is worth means two suites with the same models,
// one with the axis on and one with it off, compared by hand — the sign test
// here cannot see across suites.
//
// The id is the model id: within a suite it is unique, and it keeps a stored
// suite's runs readable without the catalogue that produced them.
export function buildEvalConfigs(
  models: readonly string[],
  tools: readonly string[],
  skills: readonly string[],
  memories: readonly string[],
): EvalConfig[] {
  reject('models', models, AGENT_MODEL_IDS);
  reject('tools', tools, AGENT_TOOL_IDS);
  reject('skills', skills, AGENT_SKILL_IDS);
  reject('memories', memories, AGENT_MEMORY_IDS);

  if (!models.length) {
    throw new BadRequestException('models must name at least one model');
  }

  // Deduplicated: two arms sharing an id would collide in the matrix and in
  // every statistic keyed by configId.
  return [...new Set(models)].map((model) => ({
    id: model,
    label: findAgentModel(model)?.label ?? model,
    model,
    tools: [...tools],
    skills: [...skills],
    memories: [...memories],
  }));
}

// The DTO already rejects unknown ids; this guards non-HTTP callers.
function reject(
  field: string,
  given: readonly string[],
  known: readonly string[],
): void {
  const unknown = given.filter((id) => !known.includes(id));
  if (unknown.length) {
    throw new BadRequestException(
      `${field} must be a subset of: ${known.join(', ')}`,
    );
  }
}
