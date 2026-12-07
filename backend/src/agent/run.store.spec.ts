import type { ConfigService } from '@nestjs/config';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentRunResult } from './agent.service.js';
import { RunStore, StoredRun, toStoredRequest } from './run.store.js';

const ID = '11111111-2222-3333-4444-555555555555';
const OTHER_ID = '99999999-8888-7777-6666-555555555555';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'eval-runs-'));
  const config = { getOrThrow: vi.fn(() => dir) } as unknown as ConfigService;

  return { dir, store: new RunStore(config) };
}

function result(overrides: Partial<AgentRunResult> = {}): AgentRunResult {
  return {
    output: 'Order A100 is shipped.',
    model: 'claude-haiku-4-5',
    toolsSelected: ['get_order'],
    skillsSelected: [],
    memoriesSelected: [],
    toolsCalled: ['get_order'],
    toolEvents: [],
    evalToolCalls: [],
    runId: ID,
    hermesRunId: 'run_abc',
    createdAt: '2026-01-01T00:00:00.000Z',
    latencyMs: 2651,
    usage: { promptTokens: 4088, completionTokens: 81 },
    ...overrides,
  };
}

function stored(overrides: Partial<StoredRun> = {}): StoredRun {
  return {
    id: ID,
    createdAt: '2026-01-01T00:00:00.000Z',
    request: { input: 'What is the status of order A100?' },
    result: result(),
    error: null,
    ...overrides,
  };
}

describe('RunStore', () => {
  it('round-trips a run through the file it writes', () => {
    const { store } = setup();
    const run = stored();

    store.save(run);

    expect(store.load(ID)).toEqual(run);
  });

  it('keeps the whole result, so a stored run can be inspected offline', () => {
    const { store } = setup();

    store.save(
      stored({
        result: result({
          evalToolCalls: [
            {
              tool: 'get_order',
              args: { order_id: 'A100' },
              result: '{"status":"shipped"}',
              isError: false,
              denied: false,
              durationMs: 0,
            },
          ],
        }),
      }),
    );

    expect(store.load(ID)?.result?.evalToolCalls).toHaveLength(1);
  });

  it('returns null for a run it has never seen', () => {
    const { store } = setup();

    expect(store.load(ID)).toBeNull();
  });

  it('refuses an id that is not a uuid rather than building a path from it', () => {
    const { dir, store } = setup();

    store.save(stored({ id: '../escaped' }));

    expect(store.load('../escaped')).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('lists newest first, so a picker opens on the most recent run', () => {
    const { store } = setup();

    store.save(stored({ id: ID, createdAt: '2026-01-01T00:00:00.000Z' }));
    store.save(stored({ id: OTHER_ID, createdAt: '2026-02-01T00:00:00.000Z' }));

    expect(store.list().map((entry) => entry.id)).toEqual([OTHER_ID, ID]);
  });

  it('summarises a completed run without loading its result', () => {
    const { store } = setup();

    store.save(stored());

    expect(store.list()).toEqual([
      {
        id: ID,
        createdAt: '2026-01-01T00:00:00.000Z',
        input: 'What is the status of order A100?',
        model: 'claude-haiku-4-5',
        status: 'completed',
        latencyMs: 2651,
        usage: { promptTokens: 4088, completionTokens: 81 },
      },
    ]);
  });

  it('summarises a failed run from the request, since it has no result', () => {
    const { store } = setup();

    store.save(
      stored({
        request: { input: 'What is the status of order A100?', model: 'opus' },
        result: null,
        error: { statusCode: 502, message: 'Hermes could not complete the run.' },
      }),
    );

    expect(store.list()[0]).toMatchObject({
      model: 'opus',
      status: 'failed',
      latencyMs: null,
      usage: null,
    });
  });

  it('truncates a long input in the index but not in the run', () => {
    const { store } = setup();
    const input = 'A'.repeat(500);

    store.save(stored({ request: { input } }));

    expect(store.list()[0].input).toHaveLength(121);
    expect(store.load(ID)?.request.input).toHaveLength(500);
  });

  it('skips a file it cannot parse instead of failing the whole listing', () => {
    const { dir, store } = setup();

    store.save(stored());
    writeFileSync(join(dir, `run-${OTHER_ID}.json`), 'not json');

    expect(store.list().map((entry) => entry.id)).toEqual([ID]);
  });

  it('ignores files that are not runs', () => {
    const { dir, store } = setup();

    writeFileSync(join(dir, 'suite-whatever.json'), '{}');
    writeFileSync(join(dir, 'notes.txt'), 'hello');

    expect(store.list()).toEqual([]);
  });
});

describe('toStoredRequest', () => {
  it('keeps the request as asked, omissions included', () => {
    expect(toStoredRequest({ input: 'hello' })).toEqual({ input: 'hello' });
  });

  // An empty tool selection means "no tools" and must not be confused with an
  // omission, which means every tool.
  it('keeps an empty selection distinct from an absent one', () => {
    expect(toStoredRequest({ input: 'hello', tools: [] })).toEqual({
      input: 'hello',
      tools: [],
    });
  });

  it('keeps every axis that was named', () => {
    expect(
      toStoredRequest({
        input: 'hello',
        model: 'claude-opus-5',
        tools: ['get_order'],
        skills: ['order-ledger-conventions'],
        memories: ['support-desk-policy'],
      }),
    ).toEqual({
      input: 'hello',
      model: 'claude-opus-5',
      tools: ['get_order'],
      skills: ['order-ledger-conventions'],
      memories: ['support-desk-policy'],
    });
  });
});
