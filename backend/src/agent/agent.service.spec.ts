import { AgentService } from './agent.service.js';

describe('AgentService', () => {
  const service = new AgentService();

  it('returns the stubbed output with a fresh run id', () => {
    const first = service.run({ input: 'hello' });
    const second = service.run({ input: 'hello' });

    expect(first.output).toBe('Success');
    expect(first.runId).not.toBe(second.runId);
    expect(Date.parse(first.createdAt)).not.toBeNaN();
  });
});
