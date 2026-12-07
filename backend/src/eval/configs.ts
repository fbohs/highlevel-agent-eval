import { AGENT_MODEL_IDS, findAgentModel } from '../agent/models.js';
import { AGENT_TOOL_IDS } from '../agent/tools/order-tools.js';

export interface EvalConfig {
  id: string;
  label: string;
  model: string;
  tools: readonly string[];
}

export type EvalConfigSummary = EvalConfig;

// A configuration is the unit of comparison: one model plus one tool selection,
// named so a result can be attributed to it. The model and tool catalogues are
// the axes; these are the points on them actually being measured.
//
// `noTools` tasks still run with the configuration's tools enabled — the signal
// is the agent choosing not to reach for one.
// Cheapest model first, matching the model catalogue, so the configuration a
// suite reaches for first is also the one that costs least to run.
export const EVAL_CONFIGS: readonly EvalConfig[] = [
  {
    id: 'haiku-both-tools',
    label: 'Haiku 4.5 · both tools',
    model: 'claude-haiku-4-5',
    tools: ['get_order', 'calculator'],
  },
  {
    id: 'opus-both-tools',
    label: 'Opus 5 · both tools',
    model: 'claude-opus-5',
    tools: ['get_order', 'calculator'],
  },
  {
    id: 'opus-lookup-only',
    label: 'Opus 5 · lookup only',
    model: 'claude-opus-5',
    tools: ['get_order'],
  },
];

// A configuration naming something outside either catalogue would fail at the
// run, one request in, after the suite has already started spending tokens.
for (const config of EVAL_CONFIGS) {
  if (!findAgentModel(config.model)) {
    throw new Error(
      `eval config ${config.id}: model must be one of ${AGENT_MODEL_IDS.join(', ')}`,
    );
  }

  const unknown = config.tools.filter((id) => !AGENT_TOOL_IDS.includes(id));
  if (unknown.length) {
    throw new Error(
      `eval config ${config.id}: unknown tools ${unknown.join(', ')}`,
    );
  }
}

export const EVAL_CONFIG_IDS: readonly string[] = EVAL_CONFIGS.map(
  (config) => config.id,
);

export function findEvalConfig(id: string): EvalConfig | undefined {
  return EVAL_CONFIGS.find((config) => config.id === id);
}

export function evalConfigCatalogue(): EvalConfigSummary[] {
  return EVAL_CONFIGS.map(({ id, label, model, tools }) => ({
    id,
    label,
    model,
    tools,
  }));
}
