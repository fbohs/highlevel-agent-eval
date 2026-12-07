import {
  GatewayTimeoutException,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { ConfigService } from '@nestjs/config';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import {
  AgentRunResult,
  AgentService,
  RunAbortedError,
} from '../src/agent/agent.service.js';
import { HERMES_CLIENT } from '../src/agent/hermes.provider.js';
import { RunStore } from '../src/agent/run.store.js';
import { SuiteStore } from '../src/eval/suite.store.js';

const ENDPOINT = '/api/v1/agent/run';

const RESULT: AgentRunResult = {
  output: 'The combined total is 169.5.',
  model: 'claude-opus-5',
  toolsSelected: ['get_order', 'calculator'],
  skillsSelected: [],
  memoriesSelected: [],
  toolsCalled: ['get_order', 'calculator'],
  toolEvents: [
    { tool: 'get_order', builtIn: false, durationMs: 5, isError: false },
    { tool: 'calculator', builtIn: false, durationMs: 2, isError: false },
  ],
  evalToolCalls: [
    {
      tool: 'get_order',
      args: { order_id: 'A100' },
      result: '{"status":"shipped","total":49.5}',
      isError: false,
      denied: false,
      durationMs: 1,
    },
  ],
  runId: '00000000-0000-4000-8000-000000000000',
  hermesRunId: 'run_abc123',
  createdAt: '2026-01-01T00:00:00.000Z',
  latencyMs: 4213,
  usage: { promptTokens: 23067, completionTokens: 117 },
};

const frames = (body: string): unknown[] =>
  body
    .split('\n\n')
    .filter((frame) => frame.startsWith('data:'))
    .map((frame) => JSON.parse(frame.slice(5)) as unknown);

describe('AgentController (e2e)', () => {
  let app: INestApplication<App>;
  let run: ReturnType<typeof vi.fn>;
  let runStore: RunStore;

  beforeEach(async () => {
    run = vi.fn().mockResolvedValue(RESULT);
    // A real store on a temporary directory rather than a stub: what the route
    // records has to survive a round trip through the file it writes.
    runStore = new RunStore({
      getOrThrow: () => mkdtempSync(join(tmpdir(), 'eval-runs-e2e-')),
    } as unknown as ConfigService);

    // The overrides keep the suite off the network, off the filesystem and
    // independent of any key or of a gitignored .env.
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(HERMES_CLIENT)
      .useValue({})
      .overrideProvider(AgentService)
      .useValue({ run })
      .overrideProvider(RunStore)
      .useValue(runStore)
      .overrideProvider(SuiteStore)
      .useValue({})
      .compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }),
    );
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('returns the agent result and forwards the validated request', async () => {
    const body = {
      input: "What's the combined total of orders A100 and A200?",
      model: 'claude-opus-5',
    };

    const response = await request(app.getHttpServer())
      .post(ENDPOINT)
      .send(body)
      .expect(200);

    expect(response.body.data).toEqual(RESULT);
    expect(run).toHaveBeenCalledWith(body);
  });

  it('serves the model catalogue without upstream call parameters', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/agent/models')
      .expect(200);

    expect(response.body.data).toContainEqual({
      id: 'claude-opus-5',
      label: 'Claude Opus 5',
    });
    for (const model of response.body.data) {
      expect(Object.keys(model).sort()).toEqual(['id', 'label']);
    }
  });

  it('serves the tool catalogue', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/agent/tools')
      .expect(200);

    expect(response.body.data).toEqual([
      { id: 'get_order', label: 'Order lookup' },
      { id: 'calculator', label: 'Calculator' },
    ]);
  });

  it('serves the skill catalogue', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/agent/skills')
      .expect(200);

    expect(response.body.data).toEqual([
      { id: 'order-ledger-conventions', label: 'Order ledger conventions' },
    ]);
  });

  it('forwards a skill selection', async () => {
    await request(app.getHttpServer())
      .post(ENDPOINT)
      .send({
        input: 'ledger ref for A100?',
        skills: ['order-ledger-conventions'],
      })
      .expect(200);

    expect(run).toHaveBeenCalledWith({
      input: 'ledger ref for A100?',
      skills: ['order-ledger-conventions'],
    });
  });

  it('rejects a skill outside the catalogue', () =>
    request(app.getHttpServer())
      .post(ENDPOINT)
      .send({ input: 'hello', skills: ['make-me-a-sandwich'] })
      .expect(400));

  it('serves the memory catalogue', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/agent/memories')
      .expect(200);

    expect(response.body.data).toEqual([
      { id: 'support-desk-policy', label: 'Support desk policy' },
    ]);
  });

  it('forwards a memory selection', async () => {
    await request(app.getHttpServer())
      .post(ENDPOINT)
      .send({
        input: 'escalation code for a damaged shipment?',
        memories: ['support-desk-policy'],
      })
      .expect(200);

    expect(run).toHaveBeenCalledWith({
      input: 'escalation code for a damaged shipment?',
      memories: ['support-desk-policy'],
    });
  });

  it('accepts an empty memory selection', () =>
    request(app.getHttpServer())
      .post(ENDPOINT)
      .send({ input: 'hello', memories: [] })
      .expect(200));

  it('rejects a memory outside the catalogue', () =>
    request(app.getHttpServer())
      .post(ENDPOINT)
      .send({ input: 'hello', memories: ['the-launch-codes'] })
      .expect(400));

  it('forwards a narrowed tool selection', async () => {
    await request(app.getHttpServer())
      .post(ENDPOINT)
      .send({ input: 'status of A100?', tools: ['get_order'] })
      .expect(200);

    expect(run).toHaveBeenCalledWith({
      input: 'status of A100?',
      tools: ['get_order'],
    });
  });

  it('accepts an empty tool selection', () =>
    request(app.getHttpServer())
      .post(ENDPOINT)
      .send({ input: 'capital of France?', tools: [] })
      .expect(200));

  it('rejects a tool outside the catalogue', () =>
    request(app.getHttpServer())
      .post(ENDPOINT)
      .send({ input: 'hello', tools: ['rm_rf'] })
      .expect(400));

  it('rejects a duplicated tool selection', () =>
    request(app.getHttpServer())
      .post(ENDPOINT)
      .send({ input: 'hello', tools: ['get_order', 'get_order'] })
      .expect(400));

  it('rejects a model outside the catalogue', () =>
    request(app.getHttpServer())
      .post(ENDPOINT)
      .send({ input: 'hello', model: 'gpt-4' })
      .expect(400));

  it('rejects an oversized input', () =>
    request(app.getHttpServer())
      .post(ENDPOINT)
      .send({ input: 'x'.repeat(8_001) })
      .expect(400));

  // Each axis is a flat array of catalogue ids. A nested envelope is not an
  // alternative spelling of one, and silently ignoring it would run an arm the
  // caller did not ask for.
  it('rejects a nested config envelope', () =>
    request(app.getHttpServer())
      .post(ENDPOINT)
      .send({ input: 'hello', config: { skills: ['search'], memory: true } })
      .expect(400));

  it('propagates the service status when a run fails', async () => {
    run.mockRejectedValue(new GatewayTimeoutException('nope'));

    await request(app.getHttpServer())
      .post(ENDPOINT)
      .send({ input: 'loop forever' })
      .expect(504);
  });

  it('streams progress frames and the result on the stream route', async () => {
    run.mockImplementation(
      (
        _dto: unknown,
        { onEvent }: { onEvent: (event: unknown) => void },
      ): Promise<AgentRunResult> => {
        onEvent({ type: 'output.delta', text: 'The combined ' });
        onEvent({ type: 'output.delta', text: 'total is 169.5.' });
        return Promise.resolve(RESULT);
      },
    );

    const response = await request(app.getHttpServer())
      .post(`${ENDPOINT}/stream`)
      .send({ input: 'hello' })
      .expect(200)
      .expect('content-type', 'text/event-stream');

    expect(frames(response.text)).toEqual([
      { type: 'output.delta', text: 'The combined ' },
      { type: 'output.delta', text: 'total is 169.5.' },
      { type: 'run.completed', data: RESULT },
    ]);
  });

  // The status is committed the moment the stream opens, so a run that fails
  // after that has to report itself in the body.
  it('reports a failed run as a frame on an already-open stream', async () => {
    run.mockRejectedValue(new GatewayTimeoutException('nope'));

    const response = await request(app.getHttpServer())
      .post(`${ENDPOINT}/stream`)
      .send({ input: 'loop forever' })
      .expect(200);

    expect(frames(response.text)).toEqual([
      { type: 'run.failed', statusCode: 504, message: 'nope' },
    ]);
  });

  it('rejects an invalid stream request before opening the stream', async () => {
    const response = await request(app.getHttpServer())
      .post(`${ENDPOINT}/stream`)
      .send({ input: 'hello', model: 'gpt-4' })
      .expect(400);

    expect(response.headers['content-type']).toContain('application/json');
    expect(run).not.toHaveBeenCalled();
  });

  it('rejects a missing input', () =>
    request(app.getHttpServer()).post(ENDPOINT).send({}).expect(400));

  it('rejects unknown fields', () =>
    request(app.getHttpServer())
      .post(ENDPOINT)
      .send({ input: 'hello', unexpected: true })
      .expect(400));

  describe('recording runs', () => {
    const RUNS = '/api/v1/agent/runs';

    it('records a completed run under the agent’s own run id', async () => {
      await request(app.getHttpServer())
        .post(ENDPOINT)
        .send({ input: 'status of A100?', tools: ['get_order'] })
        .expect(200);

      const response = await request(app.getHttpServer())
        .get(`${RUNS}/${RESULT.runId}`)
        .expect(200);

      expect(response.body.data).toEqual({
        id: RESULT.runId,
        createdAt: RESULT.createdAt,
        request: { input: 'status of A100?', tools: ['get_order'] },
        result: RESULT,
        error: null,
      });
    });

    it('records a run driven through the stream route', async () => {
      await request(app.getHttpServer())
        .post(`${ENDPOINT}/stream`)
        .send({ input: 'status of A100?' })
        .expect(200);

      const response = await request(app.getHttpServer())
        .get(`${RUNS}/${RESULT.runId}`)
        .expect(200);

      expect(response.body.data.result).toEqual(RESULT);
    });

    it('records a failed run with the status it reported', async () => {
      run.mockRejectedValue(new GatewayTimeoutException('nope'));

      await request(app.getHttpServer())
        .post(ENDPOINT)
        .send({ input: 'loop forever' })
        .expect(504);

      const [entry] = runStore.list();
      expect(entry).toMatchObject({ status: 'failed', model: null });
      expect(runStore.load(entry.id)?.error).toEqual({
        statusCode: 504,
        message: 'nope',
      });
    });

    // The service puts the run id in the body of a failure it raises once the
    // run has one, so a recorded failure lines up with its log line.
    it('records a failed run under the run id the failure carried', async () => {
      run.mockRejectedValue(
        new GatewayTimeoutException({ message: 'nope', runId: RESULT.runId }),
      );

      await request(app.getHttpServer())
        .post(ENDPOINT)
        .send({ input: 'loop forever' })
        .expect(504);

      expect(runStore.list().map((entry) => entry.id)).toEqual([RESULT.runId]);
    });

    it('serves the index newest first', async () => {
      await request(app.getHttpServer())
        .post(ENDPOINT)
        .send({ input: 'first' })
        .expect(200);
      run.mockResolvedValue({
        ...RESULT,
        runId: '00000000-0000-4000-8000-00000000ffff',
        createdAt: '2026-06-01T00:00:00.000Z',
      });
      await request(app.getHttpServer())
        .post(ENDPOINT)
        .send({ input: 'second' })
        .expect(200);

      const response = await request(app.getHttpServer())
        .get(RUNS)
        .expect(200);

      expect(response.body.data.map((entry: { input: string }) => entry.input)).toEqual([
        'second',
        'first',
      ]);
    });

    it('does not record a run the caller abandoned', async () => {
      run.mockRejectedValue(new RunAbortedError('the caller disconnected'));

      await request(app.getHttpServer())
        .post(`${ENDPOINT}/stream`)
        .send({ input: 'never mind' })
        .expect(200);

      expect(runStore.list()).toEqual([]);
    });

    it('404s for a run it never recorded', () =>
      request(app.getHttpServer())
        .get(`${RUNS}/00000000-0000-4000-8000-0000000000aa`)
        .expect(404));

    it('rejects an id that is not a uuid', () =>
      request(app.getHttpServer()).get(`${RUNS}/../../etc/passwd`).expect(404));
  });
});
