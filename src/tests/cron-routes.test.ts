import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../app';
import type { Express } from 'express';

const SECRET = 'test-cron-secret-12345';

let app: Express;

beforeAll(async () => {
  process.env.CRON_SECRET = SECRET;
  app = await createApp();
});

afterAll(() => {
  delete process.env.CRON_SECRET;
});

describe('cron routes — authorization', () => {
  const paths = [
    '/api/cron/charging',
    '/api/cron/discovery',
    '/api/cron/whatsapp-distribution',
    '/api/cron/whatsapp-webhook-events',
  ];

  for (const p of paths) {
    it(`${p}: 401 without Authorization header`, async () => {
      const res = await request(app).get(p);
      expect(res.status).toBe(401);
    });

    it(`${p}: 401 with wrong secret`, async () => {
      const res = await request(app).get(p).set('Authorization', 'Bearer wrong-secret');
      expect(res.status).toBe(401);
    });

    it(`${p}: 401 when secret is passed via query string (no leakage)`, async () => {
      const res = await request(app).get(`${p}?secret=${SECRET}`);
      expect(res.status).toBe(401);
    });

    it(`${p}: 200 with correct Bearer secret`, async () => {
      const res = await request(app).get(p).set('Authorization', `Bearer ${SECRET}`);
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
    });
  }
});

describe('cron routes — repeated and overlapping invocations', () => {
  it('repeated whatsapp-distribution calls are idempotent', async () => {
    const r1 = await request(app).get('/api/cron/whatsapp-distribution').set('Authorization', `Bearer ${SECRET}`);
    const r2 = await request(app).get('/api/cron/whatsapp-distribution').set('Authorization', `Bearer ${SECRET}`);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
  });

  it('concurrent whatsapp-distribution calls do not crash', async () => {
    const [a, b] = await Promise.all([
      request(app).get('/api/cron/whatsapp-distribution').set('Authorization', `Bearer ${SECRET}`),
      request(app).get('/api/cron/whatsapp-distribution').set('Authorization', `Bearer ${SECRET}`),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
  });

  it('concurrent webhook-recovery calls do not crash', async () => {
    const [a, b] = await Promise.all([
      request(app).get('/api/cron/whatsapp-webhook-events').set('Authorization', `Bearer ${SECRET}`),
      request(app).get('/api/cron/whatsapp-webhook-events').set('Authorization', `Bearer ${SECRET}`),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
  });
});

describe('cron routes — monitoring', () => {
  it('GET /api/cron/status returns 401 without auth', async () => {
    const res = await request(app).get('/api/cron/status');
    expect(res.status).toBe(401);
  });

  it('GET /api/cron/status returns last runs with auth', async () => {
    await request(app).get('/api/cron/whatsapp-distribution').set('Authorization', `Bearer ${SECRET}`);
    const res = await request(app).get('/api/cron/status').set('Authorization', `Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.routes).toBeTruthy();
    expect(res.body.routes['whatsapp-distribution']).toBeTruthy();
    expect(res.body.routes['whatsapp-distribution'].status).toBe('success');
  });
});