import { AGENT_MODEL_IDS } from '../agent/models.js';
import { AGENT_SKILL_IDS } from '../agent/skills.js';
import { AGENT_TOOL_IDS } from '../agent/tools/order-tools.js';
import { EVAL_CONFIGS, evalConfigCatalogue } from './configs.js';

// configs.ts validates at import, so a bad entry already fails at boot rather
// than one request into a suite. These pin the invariants it enforces: the
// failure they guard against is a configuration that runs and silently
// measures something other than the axis it names.
describe('EVAL_CONFIGS', () => {
  it('names only catalogued models, tools and skills', () => {
    for (const config of EVAL_CONFIGS) {
      expect(AGENT_MODEL_IDS).toContain(config.model);
      expect(AGENT_TOOL_IDS).toEqual(expect.arrayContaining([...config.tools]));
      expect(AGENT_SKILL_IDS).toEqual(
        expect.arrayContaining([...config.skills]),
      );
    }
  });

  it('selects either no skills or all of them', () => {
    // Hermes indexes an external skill directory whole, so there is no
    // per-skill scoping to express. A partial selection would read as one.
    for (const config of EVAL_CONFIGS) {
      expect([0, AGENT_SKILL_IDS.length]).toContain(config.skills.length);
    }
  });

  it('pairs every skills arm with one differing only in skills', () => {
    const on = EVAL_CONFIGS.filter((config) => config.skills.length);
    expect(on.length).toBeGreaterThan(0);

    // The comparison is paired, so a skills arm with no twin would be measured
    // against a different model or tool set and the verdict would not be about
    // skills at all.
    for (const config of on) {
      const twin = EVAL_CONFIGS.find(
        (other) =>
          !other.skills.length &&
          other.model === config.model &&
          other.tools.join() === config.tools.join(),
      );
      expect(twin, `no skills-off twin for ${config.id}`).toBeDefined();
    }
  });

  it('serves skills in the catalogue the UI reads', () => {
    expect(evalConfigCatalogue()).toEqual(
      EVAL_CONFIGS.map(({ id, label, model, tools, skills }) => ({
        id,
        label,
        model,
        tools,
        skills,
      })),
    );
  });
});
