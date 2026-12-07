import { BadRequestException } from '@nestjs/common';
import { AGENT_MODELS } from '../agent/models.js';
import { buildEvalConfigs } from './configs.js';

// The arms are built per request now, so the invariants that used to be pinned
// on a static catalogue are pinned here instead. The failure they guard
// against is unchanged: a suite that runs and silently measures something
// other than the axis it names.
describe('buildEvalConfigs', () => {
  const models = AGENT_MODELS.map((model) => model.id);

  it('builds one arm per model, keyed by the model id', () => {
    const configs = buildEvalConfigs(models, ['get_order'], [], []);

    expect(configs.map((config) => config.id)).toEqual(models);
    expect(configs.map((config) => config.label)).toEqual(
      AGENT_MODELS.map((model) => model.label),
    );
  });

  it('gives every arm the same tools, skills and memories', () => {
    // The whole point of the shape: arms differ in the model and in nothing
    // else, so a head-to-head verdict is attributable to the model.
    const configs = buildEvalConfigs(
      models,
      ['get_order', 'calculator'],
      ['order-ledger-conventions'],
      ['support-desk-policy'],
    );

    for (const config of configs) {
      expect(config.tools).toEqual(['get_order', 'calculator']);
      expect(config.skills).toEqual(['order-ledger-conventions']);
      expect(config.memories).toEqual(['support-desk-policy']);
    }
  });

  it('deduplicates models', () => {
    // Two arms sharing an id would collide in the matrix and in every
    // statistic keyed by configId.
    const configs = buildEvalConfigs(
      ['claude-haiku-4-5', 'claude-haiku-4-5'],
      [],
      [],
      [],
    );

    expect(configs).toHaveLength(1);
  });

  it('accepts an empty tool, skill and memory selection', () => {
    const [config] = buildEvalConfigs(['claude-haiku-4-5'], [], [], []);

    expect(config.tools).toEqual([]);
    expect(config.skills).toEqual([]);
    expect(config.memories).toEqual([]);
  });

  it('rejects an empty model selection', () => {
    expect(() => buildEvalConfigs([], [], [], [])).toThrow(BadRequestException);
  });

  it.each([
    ['models', ['gpt-4'], [], [], []],
    ['tools', ['claude-haiku-4-5'], ['rm'], [], []],
    ['skills', ['claude-haiku-4-5'], [], ['nope'], []],
    ['memories', ['claude-haiku-4-5'], [], [], ['nope']],
  ])('rejects an unknown %s id', (_field, givenModels, tools, skills, memories) => {
    expect(() =>
      buildEvalConfigs(
        givenModels as string[],
        tools as string[],
        skills as string[],
        memories as string[],
      ),
    ).toThrow(BadRequestException);
  });

  it('copies the selections rather than aliasing them', () => {
    // The arms are stored in the suite file; a caller mutating its own array
    // afterwards must not rewrite what the suite says it ran.
    const tools = ['get_order'];
    const [config] = buildEvalConfigs(['claude-haiku-4-5'], tools, [], []);
    tools.push('calculator');

    expect(config.tools).toEqual(['get_order']);
  });
});
