import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../app';
import type { Express } from 'express';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { UPLOAD_DIR } from '../lib/paths';

let app: Express;

beforeAll(async () => {
  app = await createApp();
});

afterAll(() => {});

describe('health & public pages', () => {
  it('GET /api/health returns ok with service name', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.service).toContain('DERRICK');
  });

  it('GET / serves the public site', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.text).toContain('DERRICK');
  });

  it('GET /admin serves the admin panel', async () => {
    const res = await request(app).get('/admin').redirects(1);
    expect(res.status).toBe(200);
    expect(res.text).toContain('Admin');
  });

  it('GET /api/nope returns JSON 404', async () => {
    const res = await request(app).get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('Not Found');
  });
});

describe('auth & protected routes', () => {
  it('admin can login (session cookie established)', async () => {
    const res = await request(app)
      .post('/api/admin/login')
      .send({ password: process.env.ADMIN_PASSWORD || 'testpass' });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  it('admin login fails with wrong password', async () => {
    const res = await request(app)
      .post('/api/admin/login')
      .send({ password: 'wrongpass' });
    expect(res.status).toBe(401);
  });

  it('GET /api/admin/me reflects login state', async () => {
    const anon = await request(app).get('/api/admin/me');
    expect(anon.status).toBe(200);
    expect(anon.body.isAdmin).toBe(false);

    const agent = request.agent(app);
    await agent.post('/api/admin/login').send({ password: process.env.ADMIN_PASSWORD || 'testpass' });
    const authed = await agent.get('/api/admin/me');
    expect(authed.status).toBe(200);
    expect(authed.body.isAdmin).toBe(true);
  });

  it('GET /api/leads blocked without admin login', async () => {
    const res = await request(app).get('/api/leads');
    expect(res.status).toBe(401);
  });

  it('POST /api/cars blocked without admin login', async () => {
    const res = await request(app).post('/api/cars').send({
      name: 'Hijacked',
      category: 'suv',
      price: 1,
    });
    expect(res.status).toBe(401);
  });
});

describe('cars CRUD (admin)', () => {
  it('admin can create, list, update and delete a car', async () => {
    const agent = request.agent(app);
    await agent.post('/api/admin/login').send({ password: process.env.ADMIN_PASSWORD || 'testpass' });

    const created = await agent.post('/api/cars').send({
      name: 'Toyota Land Cruiser',
      category: 'suv',
      price: 85000,
      year: 2020,
      location: 'Kigali',
    });
    expect(created.status).toBe(201);
    expect(created.body.car.id).toBeTruthy();
    const id = created.body.car.id;

    const listed = await agent.get('/api/cars');
    expect(listed.status).toBe(200);
    expect(listed.body.cars.some((c: { id: number }) => c.id === id)).toBe(true);

    const updated = await agent.put(`/api/cars/${id}`).send({ price: 90000 });
    expect(updated.status).toBe(200);
    expect(updated.body.car.price).toBe(90000);

    const gone = await agent.delete(`/api/cars/${id}`);
    expect(gone.status).toBe(200);
  });

  it('lets an admin delete the main photo and its gallery copy', async () => {
    const agent = request.agent(app);
    await agent.post('/api/admin/login').send({ password: process.env.ADMIN_PASSWORD || 'testpass' });

    const created = await agent.post('/api/cars').send({
      name: 'Photo Deletion Test',
      category: 'suv',
      price: 1000,
      year: 2021,
      location: 'Kigali',
      image: '/images/cars/photo-test-a.jpg',
      gallery: ['/images/cars/photo-test-a.jpg', '/images/cars/photo-test-b.jpg'],
    });
    expect(created.status).toBe(201);
    const id = created.body.car.id;

    // Removing the main photo and its gallery entry leaves the next photo.
    const next = await agent.put(`/api/cars/${id}`).send({
      image: '',
      gallery: ['/images/cars/photo-test-b.jpg'],
    });
    expect(next.status).toBe(200);
    expect(next.body.car.image).toBe('/images/cars/photo-test-b.jpg');

    // Removing every photo clears the listing image rather than restoring it.
    const cleared = await agent.put(`/api/cars/${id}`).send({ image: '', gallery: [] });
    expect(cleared.status).toBe(200);
    expect(cleared.body.car.image).toBe('');

    await agent.delete(`/api/cars/${id}`);
  });

  it('removes the stored file when an uploaded main photo is replaced', async () => {
    const agent = request.agent(app);
    await agent.post('/api/admin/login').send({ password: process.env.ADMIN_PASSWORD || 'testpass' });

    const name = `api-photo-${Date.now()}-${Math.round(Math.random() * 1e9)}.jpg`;
    const file = path.join(UPLOAD_DIR, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, 'photo-bytes');

    const created = await agent.post('/api/cars').send({
      name: 'Photo Replacement Test',
      category: 'suv',
      price: 1000,
      year: 2021,
      location: 'Kigali',
      image: `/images/cars/${name}`,
      gallery: [],
    });
    expect(created.status).toBe(201);
    const id = created.body.car.id;
    expect(existsSync(file)).toBe(true);

    const replacement = `/images/cars/replacement-${name}`;
    const updated = await agent.put(`/api/cars/${id}`).send({ image: replacement });
    expect(updated.status).toBe(200);
    expect(updated.body.car.image).toBe(replacement);
    expect(existsSync(file)).toBe(false);

    await agent.delete(`/api/cars/${id}`);
  });
});

describe('leads API', () => {
  it('saves a lead from the public form with name + phone', async () => {
    const res = await request(app).post('/api/leads').send({
      name: 'Jean Test',
      phone: '+250700123456',
      interest: 'Toyota Camry',
    });
    expect(res.status).toBe(201);
    expect(res.body.lead.name).toBe('Jean Test');
  });

  it('rejects a lead without name or phone', async () => {
    const res = await request(app).post('/api/leads').send({ name: '' });
    expect(res.status).toBe(400);
  });

  it('lists saved leads as admin', async () => {
    const agent = request.agent(app);
    await agent.post('/api/admin/login').send({ password: process.env.ADMIN_PASSWORD || 'testpass' });
    const res = await agent.get('/api/leads');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.leads)).toBe(true);
  });

  it('non-admin cannot list leads', async () => {
    const res = await request(app).get('/api/leads');
    expect(res.status).toBe(401);
  });
});

describe('per-vehicle financing (admin)', () => {
  it('stores and returns financing options for a car', async () => {
    const agent = request.agent(app);
    await agent.post('/api/admin/login').send({ password: process.env.ADMIN_PASSWORD || 'testpass' });

    const created = await agent.post('/api/cars').send({
      name: 'Financing Test Car',
      category: 'suv',
      price: 57000000,
      year: 2024,
      location: 'Kigali',
      financing: {
        cash: true,
        tungaTaxi: true,
        tungaIyawe: false,
        withoutBank: true,
        withoutBankUpfront: 5700000,
        withoutBankPeriodMonths: 12,
      },
    });
    expect(created.status).toBe(201);
    const id = created.body.car.id;
    expect(created.body.car.financing.tungaTaxi).toBe(true);
    expect(created.body.car.financing.tungaIyawe).toBe(false);
    expect(created.body.car.financing.withoutBankUpfront).toBe(5700000);

    const updated = await agent.put(`/api/cars/${id}`).send({
      financing: { cash: true, tungaTaxi: false, tungaIyawe: true, withoutBank: false },
    });
    expect(updated.status).toBe(200);
    expect(updated.body.car.financing.tungaTaxi).toBe(false);
    expect(updated.body.car.financing.tungaIyawe).toBe(true);

    const rejected = await agent.put(`/api/cars/${id}`).send({
      financing: { withoutBank: true, withoutBankUpfront: -5 },
    });
    expect(rejected.status).toBe(400);

    await agent.delete(`/api/cars/${id}`);
  });
});

describe('settings API', () => {
  it('public visitor settings are readable', async () => {
    const res = await request(app).get('/api/settings');
    expect(res.status).toBe(200);
  });

  it('admin can update settings', async () => {
    const agent = request.agent(app);
    await agent.post('/api/admin/login').send({ password: process.env.ADMIN_PASSWORD || 'testpass' });
    const res = await agent.put('/api/settings').send({ heroImage: '/images/hero/banner.jpg' });
    expect(res.status).toBe(200);
    expect(res.body.heroImage).toBe('/images/hero/banner.jpg');
  });
});



