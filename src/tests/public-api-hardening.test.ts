import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import crypto from 'node:crypto';
import { createApp } from '../app';
import * as whatsapp from '../services/whatsapp';
import type { Express } from 'express';

let app: Express;

beforeAll(async () => {
  app = await createApp();
});

describe('public lead form', () => {
  it('validates input, saves real leads and throttles a burst from one address', async () => {
    // Valid lead.
    const ok = await request(app)
      .post('/api/leads')
      .send({ name: 'Jean Test', phone: '+250 788 123 456', interest: 'BYD Atto 3' });
    expect(ok.status).toBe(201);
    expect(ok.body.lead.name).toBe('Jean Test');

    // Not a phone number.
    const badPhone = await request(app).post('/api/leads').send({ name: 'Jean', phone: 'call me' });
    expect(badPhone.status).toBe(400);

    // Long field.
    const tooLong = await request(app)
      .post('/api/leads')
      .send({ name: 'x'.repeat(81), phone: '+250788123456' });
    expect(tooLong.status).toBe(400);

    // Two more real messages fill the window (5 total).
    for (let i = 0; i < 2; i++) {
      const res = await request(app)
        .post('/api/leads')
        .send({ name: `Visitor ${i}`, phone: '+250788123456', interest: 'General' });
      expect(res.status).toBe(201);
    }

    const throttled = await request(app)
      .post('/api/leads')
      .send({ name: 'Visitor 6', phone: '+250788123456' });
    expect(throttled.status).toBe(429);
  });
});

describe('chat endpoint', () => {
  it('rejects an empty conversation', async () => {
    const res = await request(app).post('/api/chat').send({ messages: [] });
    expect(res.status).toBe(400);
  });

  it('reports the assistant as unavailable when no AI key is configured', async () => {
    const res = await request(app)
      .post('/api/chat')
      .send({ messages: [{ role: 'user', content: 'Muraho' }] });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('assistant_unavailable');
  });
});

describe('whatsapp webhook', () => {
  it('keeps inbox and integration status private behind admin authentication', async () => {
    const status = await request(app).get('/api/whatsapp/status');
    const messages = await request(app).get('/api/whatsapp/messages');
    expect(status.status).toBe(401);
    expect(messages.status).toBe(401);
  });

  it('accepts an unsigned delivery when no app secret is configured', async () => {
    const res = await request(app)
      .post('/api/whatsapp/webhook')
      .send({ object: 'whatsapp_business_account', entry: [] });
    expect(res.status).toBe(200);
  });

  it('verifies the X-Hub-Signature-256 HMAC when a secret is configured', async () => {
    process.env.WA_APP_SECRET = 'test-app-secret';
    const body = Buffer.from('{"object":"whatsapp_business_account"}');
    const good = 'sha256=' + crypto.createHmac('sha256', 'test-app-secret').update(body).digest('hex');

    expect(whatsapp.signatureConfigured()).toBe(true);
    expect(whatsapp.verifySignature(body, good)).toBe(true);
    expect(whatsapp.verifySignature(body, good.toUpperCase().replace('SHA256=', 'sha256='))).toBe(true);
    expect(whatsapp.verifySignature(Buffer.from('tampered body'), good)).toBe(false);
    expect(whatsapp.verifySignature(body, 'sha256=deadbeef')).toBe(false);
    expect(whatsapp.verifySignature(body, undefined)).toBe(false);
    expect(whatsapp.verifySignature(undefined, good)).toBe(false);

    // And the route itself now refuses an unsigned delivery but accepts a signed one.
    const unsigned = await request(app)
      .post('/api/whatsapp/webhook')
      .send({ object: 'whatsapp_business_account', entry: [] });
    expect(unsigned.status).toBe(403);

    const payload = '{"object":"whatsapp_business_account","entry":[]}';
    const signature = 'sha256=' + crypto.createHmac('sha256', 'test-app-secret').update(payload).digest('hex');
    const signed = await request(app)
      .post('/api/whatsapp/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signature)
      .send(payload);
    expect(signed.status).toBe(200);

    delete process.env.WA_APP_SECRET;
  });
});
