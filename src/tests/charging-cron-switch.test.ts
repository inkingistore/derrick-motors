import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * C7 — `CHARGING_ENABLED` is the master switch for **all** automatic charging
 * work. Before this fix the in-process scheduler honoured it but the Vercel
 * cron (`/api/cron/charging`) ran whenever provider credentials existed.
 *
 * The provider and sync layers are mocked so the suite proves *routing* and
 * *gating* only: no network, no credentials, no database writes.
 */

vi.mock('../services/charging/providers', () => ({
  CHARGING_PROVIDERS: [{ key: 'switchnet', label: 'Switch Net', isConfigured: () => true }],
  getProvider: () => null,
}));

vi.mock('../services/charging/sync', () => ({
  syncProvider: vi.fn(async () => ({
    status: 'ok',
    imported: 0,
    updated: 0,
    duplicatesMerged: 0,
    deactivated: 0,
    error: null,
  })),
  syncAllProviders: vi.fn(async () => []),
  providerHealth: vi.fn(() => []),
}));

import request from 'supertest';
import { createApp } from '../index';
import { config } from '../config';
import { runCatalogSync } from '../services/charging/scheduler';
import { syncProvider } from '../services/charging/sync';

const app = createApp();
const sync = vi.mocked(syncProvider);

const originalCharging = process.env.CHARGING_ENABLED;
const originalCronSecret = process.env.CRON_SECRET;

beforeEach(() => {
  process.env.CRON_SECRET = 'test-cron-secret';
  sync.mockClear();
});

afterEach(() => {
  if (originalCharging === undefined) delete process.env.CHARGING_ENABLED;
  else process.env.CHARGING_ENABLED = originalCharging;
  if (originalCronSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = originalCronSecret;
});

function cronRequest() {
  return request(app).get('/api/cron/charging').set('Authorization', 'Bearer test-cron-secret');
}

describe('CHARGING_ENABLED gates the charging cron', () => {
  it('skips the run when the switch is missing, with no provider call', async () => {
    delete process.env.CHARGING_ENABLED;
    expect(config.charging.enabled).toBe(false);

    const res = await cronRequest();

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, skipped: true });
    expect(String(res.body.reason)).toContain('CHARGING_ENABLED');
    expect(sync).not.toHaveBeenCalled();
  });

  it('skips the run when the switch is explicitly false', async () => {
    process.env.CHARGING_ENABLED = 'false';

    const res = await cronRequest();

    expect(res.body).toMatchObject({ ok: true, skipped: true });
    expect(sync).not.toHaveBeenCalled();
  });

  it('runs the normal sync when enabled (existing behaviour preserved)', async () => {
    process.env.CHARGING_ENABLED = 'true';
    expect(config.charging.enabled).toBe(true);

    const res = await cronRequest();

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.skipped).toBeUndefined();
    expect(typeof res.body.durationMs).toBe('number');
    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledWith('switchnet', { triggeredBy: 'cron' });
  });

  it('treats a case-insensitive "TRUE" as enabled', async () => {
    process.env.CHARGING_ENABLED = 'TRUE';
    await cronRequest();
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it('rejects an unauthenticated call before doing any work, even when enabled', async () => {
    process.env.CHARGING_ENABLED = 'true';

    const res = await request(app).get('/api/cron/charging');

    expect(res.status).toBe(401);
    expect(sync).not.toHaveBeenCalled();
  });
});

describe('the master switch holds for every automatic caller', () => {
  it('runCatalogSync is a no-op when disabled', async () => {
    delete process.env.CHARGING_ENABLED;
    await runCatalogSync('test');
    expect(sync).not.toHaveBeenCalled();
  });

  it('runCatalogSync syncs configured providers when enabled', async () => {
    process.env.CHARGING_ENABLED = 'true';
    await runCatalogSync('test');
    expect(sync).toHaveBeenCalledWith('switchnet', { triggeredBy: 'test' });
  });
});
