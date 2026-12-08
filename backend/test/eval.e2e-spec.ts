import {
  BadGatewayException,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AgentService } from '../src/agent/agent.service.js';
import { HERMES_CLIENT } from '../src/agent/hermes.provider.js';
import { EvalService, ScoredSuite } from '../src/eval/eval.service.js';
import { SuiteStore } from '../src/eval/suite.store.js';
import { AppModule } from '../src/app.module.js';

const ENDPOINT = '/api/v1/eval';
const SUITE_ID = '00000000-0000-4000-8000-000000000000';

const SCORED: ScoredSuite = {
  suite: {
    id: SUITE_ID,
    createdAt: '2026-01-01T00:00:00.000Z',
    completedAt: '2026-01-01T00:08:00.000Z',
    configs: [
      {
        id: 'claude-opus-5',
        label: 'Claude Opus 5',
        model: 'claude-opus-5',
        tools: ['get_order'],
        skills: [],
        memories: [],
      },
      {
        id: 'claude-haiku-4-5',
        label: 'Claude Haiku 4.5',
        model: 'claude-haiku-4-5',
        tools: ['get_order'],
        skills: [],
        memories: [],
      },
    ],
    configIds: ['claude-opus-5', 'claude-haiku-4-5'],
    taskIds: ['order-status'],
    repeats: 1,
    total: 2,
    runs: [],
  },
  summary: { configs: [], comparisons: [] },
};

const frames = (body: string): unknown[] =>
  body
    .split('\n\n')
    .filter((frame) => frame.startsWith('data:'))
    .map((frame) => JSON.parse(frame.slice(5)) as unknown);

describe('EvalController (e2e)', () => {
  let app: INestApplication<App>;
  let runSuite: ReturnType<typeof vi.fn>;
  let load: ReturnType<typeof vi.fn>;
  let list: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    runSuite = vi.fn().mockResolvedValue(SCORED);
    load = vi.fn().mockReturnValue(SCORED);
    list = vi.fn().mockReturnValue([]);

    // The overrides keep the suite off the network and off the filesystem, and
    // independent of a gitignored .env.
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(HERMES_CLIENT)
      .useValue({})
      .overrideProvider(AgentService)
      .useValue({ run: vi.fn() })
      .overrideProvider(SuiteStore)
      .useValue({})
      .overrideProvider(EvalService)
      .useValue({ runSuite, load, list })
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

  it('serves the task catalogue with the checks each task applies', async () => {
    const response = await request(app.getHttpServer())
      .get(`${ENDPOINT}/tasks`)
      .expect(200);

    expect(response.body.data).toHaveLength(24);
    expect(response.body.data).toContainEqual({
      id: 'order-status',
      label: 'Look up a status',
      input: 'What is the status of order A100?',
      expect: { contains: ['shipped'], mustUse: ['get_order'] },
    });
    // The skills tasks turn on a convention stated only in the fixture skill,
    // so the answer cannot be reasoned to and the axis measures the skill.
    expect(response.body.data).toContainEqual({
      id: 'ledger-ref-shipped',
      label: 'Ledger reference, shipped',
      input: 'What is the ledger reference for order A100?',
      expect: { contains: ['HL-S-100-4950'], mustUse: ['get_order'] },
    });
    // The memory tasks turn on a fact stated only in the fixture memory, and
    // assert on the answer alone: these questions are order-adjacent enough
    // that a tooled arm may reach for get_order, and failing a memory-on arm
    // for that would read as the memory not having helped.
    expect(response.body.data).toContainEqual({
      id: 'escalation-code-damaged',
      label: 'Escalation code for a damaged shipment',
      input:
        'What is our internal escalation code for a damaged shipment? Answer with just the code.',
      expect: { contains: ['PLUM-8831'] },
    });
  });

  it('streams the suite as it is scored', async () => {
    runSuite.mockImplementation(
      (
        _dto: unknown,
        { onEvent }: { onEvent: (event: unknown) => void },
      ): Promise<ScoredSuite> => {
        onEvent({ type: 'suite.started', suite: SCORED.suite });
        onEvent({ type: 'suite.completed', ...SCORED });
        return Promise.resolve(SCORED);
      },
    );

    const response = await request(app.getHttpServer())
      .post(`${ENDPOINT}/suites/stream`)
      .send({ models: ['claude-opus-5'], tasks: ['order-status'] })
      .expect(200)
      .expect('content-type', 'text/event-stream');

    expect(frames(response.text)).toEqual([
      { type: 'suite.started', suite: SCORED.suite },
      { type: 'suite.completed', ...SCORED },
    ]);
  });

  it('forwards the validated request', async () => {
    await request(app.getHttpServer())
      .post(`${ENDPOINT}/suites/stream`)
      .send({ models: ['claude-opus-5'], tools: ['get_order'], repeats: 5 })
      .expect(200);

    expect(runSuite).toHaveBeenCalledWith(
      { models: ['claude-opus-5'], tools: ['get_order'], repeats: 5 },
      expect.objectContaining({}),
    );
  });

  // The status is committed the moment the stream opens.
  it('reports a failed suite as a frame on an already-open stream', async () => {
    runSuite.mockRejectedValue(new BadGatewayException('hermes is down'));

    const response = await request(app.getHttpServer())
      .post(`${ENDPOINT}/suites/stream`)
      .send({})
      .expect(200);

    expect(frames(response.text)).toEqual([
      { type: 'suite.failed', statusCode: 502, message: 'hermes is down' },
    ]);
  });

  it('rejects an invalid request before opening the stream', async () => {
    const response = await request(app.getHttpServer())
      .post(`${ENDPOINT}/suites/stream`)
      .send({ models: ['gpt-5-yolo'] })
      .expect(400);

    expect(response.headers['content-type']).toContain('application/json');
    expect(runSuite).not.toHaveBeenCalled();
  });

  it('rejects an unknown task', () =>
    request(app.getHttpServer())
      .post(`${ENDPOINT}/suites/stream`)
      .send({ tasks: ['no-such-task'] })
      .expect(400));

  it('rejects an empty model selection, which has no meaning here', () =>
    request(app.getHttpServer())
      .post(`${ENDPOINT}/suites/stream`)
      .send({ models: [] })
      .expect(400));

  // Unlike `models` and `tasks`, an empty list here means "every arm with no
  // memory at all", which is the quickest way to see what the memory was worth.
  it('accepts an empty memory selection', async () => {
    await request(app.getHttpServer())
      .post(`${ENDPOINT}/suites/stream`)
      .send({ tasks: ['escalation-code-damaged'], memories: [] })
      .expect(200);

    expect(runSuite).toHaveBeenCalledWith(
      { tasks: ['escalation-code-damaged'], memories: [] },
      expect.objectContaining({}),
    );
  });

  it('rejects a tool outside the catalogue', () =>
    request(app.getHttpServer())
      .post(`${ENDPOINT}/suites/stream`)
      .send({ tools: ['rm'] })
      .expect(400));

  it('rejects a memory outside the catalogue', () =>
    request(app.getHttpServer())
      .post(`${ENDPOINT}/suites/stream`)
      .send({ memories: ['the-launch-codes'] })
      .expect(400));

  it('rejects a repeat count that would run for hours', () =>
    request(app.getHttpServer())
      .post(`${ENDPOINT}/suites/stream`)
      .send({ repeats: 50 })
      .expect(400));

  it('rejects a fractional repeat count', () =>
    request(app.getHttpServer())
      .post(`${ENDPOINT}/suites/stream`)
      .send({ repeats: 1.5 })
      .expect(400));

  it('rejects unknown fields', () =>
    request(app.getHttpServer())
      .post(`${ENDPOINT}/suites/stream`)
      .send({ repeats: 1, parallel: true })
      .expect(400));

  it('lists the suites that have been run', async () => {
    list.mockReturnValue([{ id: SUITE_ID, total: 2, completed: 2 }]);

    const response = await request(app.getHttpServer())
      .get(`${ENDPOINT}/suites`)
      .expect(200);

    expect(response.body.data).toEqual([
      { id: SUITE_ID, total: 2, completed: 2 },
    ]);
  });

  it('serves one suite with its summary', async () => {
    const response = await request(app.getHttpServer())
      .get(`${ENDPOINT}/suites/${SUITE_ID}`)
      .expect(200);

    expect(response.body.data).toEqual(SCORED);
    expect(load).toHaveBeenCalledWith(SUITE_ID);
  });

  it('is a 404 for a suite that was never run', async () => {
    load.mockReturnValue(null);

    await request(app.getHttpServer())
      .get(`${ENDPOINT}/suites/${SUITE_ID}`)
      .expect(404);
  });

  // The id reaches a file path, so anything that is not a uuid stops at the
  // pipe rather than at the store.
  it('is a 400 for an id that is not a uuid', async () => {
    await request(app.getHttpServer())
      .get(`${ENDPOINT}/suites/..%2F..%2Fetc%2Fpasswd`)
      .expect(400);

    expect(load).not.toHaveBeenCalled();
  });
});
