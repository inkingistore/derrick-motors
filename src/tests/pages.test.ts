import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../app';
import type { Express } from 'express';

let app: Express;

beforeAll(async () => {
  app = await createApp();
});

describe('dedicated public pages (clean URLs)', () => {
  const pages: Array<[string, string]> = [
    ['/charging', 'chargingGrid'],
    ['/financing', 'CHOOSE HOW'],
    ['/contact', 'contactForm'],
    ['/amabwiriza', 'privacy'],
    ['/car/13', 'pdMainImg'],
  ];

  for (const [path, marker] of pages) {
    it(`GET ${path} serves the matching page`, async () => {
      const res = await request(app).get(path);
      expect(res.status).toBe(200);
      expect(res.text).toContain(marker);
      expect(String(res.headers['cache-control'])).toContain('no-cache');
    });
  }

  it('the homepage links to the dedicated pages', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.text).toContain('/js/site.js');
    expect(res.text).toContain('data-site="header"');
  });
});
