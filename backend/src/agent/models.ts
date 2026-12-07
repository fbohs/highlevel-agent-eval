export interface AgentModel {
  id: string;
  label: string;
}

export type AgentModelSummary = AgentModel;

// Hermes is the harness under test; the model is the variable being compared,
// so these ids are the Claude models Hermes routes a turn to. The catalogue is
// backend-owned: a request may only name an id from here.
//
// Ordered cheapest and least capable first. The UI offers them in this order,
// so the obvious choice is also the one that costs least to try.
export const AGENT_MODELS: readonly AgentModel[] = [
  { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' },
  { id: 'claude-sonnet-5', label: 'Claude Sonnet 5' },
  { id: 'claude-opus-5', label: 'Claude Opus 5' },
];

const DEFAULT_MODEL_ID = 'claude-haiku-4-5';

// Named rather than taken from index 0, so reordering the catalogue for display
// cannot silently change what an unspecified run costs.
export const DEFAULT_AGENT_MODEL: AgentModel = (() => {
  const model = AGENT_MODELS.find(({ id }) => id === DEFAULT_MODEL_ID);
  if (!model)
    throw new Error(
      `default model ${DEFAULT_MODEL_ID} is not in the catalogue`,
    );

  return model;
})();

export const AGENT_MODEL_IDS: readonly string[] = AGENT_MODELS.map(
  (model) => model.id,
);

export function findAgentModel(id: string): AgentModel | undefined {
  return AGENT_MODELS.find((model) => model.id === id);
}

export function agentModelCatalogue(): AgentModelSummary[] {
  return AGENT_MODELS.map(({ id, label }) => ({ id, label }));
}
