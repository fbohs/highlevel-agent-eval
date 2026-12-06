import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';

const ENDPOINT = '/api/v1/agent/run';

describe('AgentController (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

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

  it('returns the stubbed agent output', async () => {
    const response = await request(app.getHttpServer())
      .post(ENDPOINT)
      .send({
        input: 'hello',
        config: { model: 'claude-opus-5', skills: ['search'], memory: true },
      })
      .expect(200);

    expect(response.body.data).toMatchObject({ output: 'Success' });
    expect(response.body.data.runId).toEqual(expect.any(String));
    expect(response.body.data.createdAt).toEqual(expect.any(String));
  });

  it('rejects a missing input', () =>
    request(app.getHttpServer()).post(ENDPOINT).send({}).expect(400));

  it('rejects unknown fields', () =>
    request(app.getHttpServer())
      .post(ENDPOINT)
      .send({ input: 'hello', unexpected: true })
      .expect(400));
});
