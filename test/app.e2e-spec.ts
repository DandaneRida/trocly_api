import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';

describe('AppController (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  it('/ (GET) and /health (GET)', async () => {
    const rootRes = await request(app.getHttpServer()).get('/').expect(200);
    expect(rootRes.body).toMatchObject({
      status: 'ok',
      service: 'trocly_api',
      version: '2.0',
    });

    const healthRes = await request(app.getHttpServer())
      .get('/health')
      .expect(200);
    expect(healthRes.body.status).toBe('ok');
  });

  afterEach(async () => {
    await app.close();
  });
});
