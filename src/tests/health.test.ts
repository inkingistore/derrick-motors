import { describe, it, expect, afterEach, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../app';
import { sql } from '../db/connection';

const app = createApp();

afterEach(() => vi.restoreAllMocks());

describe('health readiness', () => {
  it('returns degraded when the database read fails', async () => {
    vi.spyOn(sql, 'get').mockRejectedValueOnce(new Error('database unavailable'));
    const response = await request(app).get('/api/health').expect(503);
    expect(response.body.status).toBe('degraded');
    expect(response.body.databaseReady).toBe(false);
  });

  it('does not mark the service unhealthy solely because optional persistent storage is missing in production', async () => {
    const previous = { NODE_ENV: process.env.NODE_ENV, VERCEL: process.env.VERCEL, SUPABASE_URL: process.env.SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY };
    process.env.NODE_ENV = 'production';
    process.env.VERCEL = '1';
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    try {
      vi.spyOn(sql, 'get').mockResolvedValueOnce({ health_check: 1 } as any);
      const response = await request(app).get('/api/health').expect(200);
      expect(response.body.status).toBe('ok');
      expect(response.body.storage).toBe('missing');
      expect(response.body.storagePersistent).toBe(false);
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
