export interface AgentModel {
  id: string;
  label: string;
}

export type AgentModelSummary = AgentModel;

// Hermes is the harness under test; the model is the variable being compared,
// so these ids are the Claude models Hermes routes a turn to. The catalogue is
// backend-owned: a request may only name an id from here.
export const AGENT_MODELS: readonly AgentModel[] = [
  { id: 'claude-opus-5', label: 'Claude Opus 5' },
  { id: 'claude-sonnet-5', label: 'Claude Sonnet 5' },
  { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' },
];

export const DEFAULT_AGENT_MODEL: AgentModel = AGENT_MODELS[0];

export const AGENT_MODEL_IDS: readonly string[] = AGENT_MODELS.map(
  (model) => model.id,
);

export function findAgentModel(id: string): AgentModel | undefined {
  return AGENT_MODELS.find((model) => model.id === id);
}

export function agentModelCatalogue(): AgentModelSummary[] {
  return AGENT_MODELS.map(({ id, label }) => ({ id, label }));
}
