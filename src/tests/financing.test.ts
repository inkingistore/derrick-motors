import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../app';
import type { Express } from 'express';
import {
  normalizeFinancing,
  computeFinancingSummary,
  FinancingValidationError,
} from '../services/financing';

describe('financing: normalization & visibility', () => {
  it('only enabled methods appear in the customer summary', () => {
    const fin = normalizeFinancing({
      methods: {
        cash: { enabled: false },
        tungaTaxi: { enabled: true },
        tungaIyawe: { enabled: false },
        withoutBank: { enabled: false },
      },
    });
    const summary = computeFinancingSummary(10_000_000, fin);
    expect(summary.map((o) => o.method)).toEqual(['tungaTaxi']);
  });

  it('defaults Cash on and the others off for a new vehicle', () => {
    const fin = normalizeFinancing({});
    expect(fin.cash).toBe(true);
    expect(fin.tungaTaxi).toBe(false);
    expect(fin.tungaIyawe).toBe(false);
    expect(fin.withoutBank).toBe(false);
    expect(computeFinancingSummary(1_000_000, fin).map((o) => o.method)).toEqual(['cash']);
  });
});

describe('financing: deposit calculations', () => {
  it('applies 10% for Tunga Taxi and 20% for Tunga Iyawe', () => {
    const fin = normalizeFinancing({
      methods: { tungaTaxi: { enabled: true }, tungaIyawe: { enabled: true } },
    });
    const summary = computeFinancingSummary(57_000_000, fin);
    const taxi = summary.find((o) => o.method === 'tungaTaxi')!;
    const iyawe = summary.find((o) => o.method === 'tungaIyawe')!;

    expect(taxi.depositPercent).toBe(10);
    expect(taxi.upfront).toBe(5_700_000);
    expect(taxi.remaining).toBe(51_300_000);

    expect(iyawe.depositPercent).toBe(20);
    expect(iyawe.upfront).toBe(11_400_000);
    expect(iyawe.remaining).toBe(45_600_000);
  });

  it('honours an admin percentage override', () => {
    const fin = normalizeFinancing({ methods: { tungaTaxi: { enabled: true, depositPercent: 15 } } });
    const o = computeFinancingSummary(10_000_000, fin).find((x) => x.method === 'tungaTaxi')!;
    expect(o.upfront).toBe(1_500_000);
  });

  it('honours a fixed upfront for Without Bank without a universal percentage', () => {
    const fin = normalizeFinancing({
      methods: {
        withoutBank: { enabled: true, upfrontAmount: 5_700_000, repaymentMonths: 12, monthlyPayment: 400_000 },
      },
    });
    const o = computeFinancingSummary(20_000_000, fin).find((x) => x.method === 'withoutBank')!;
    expect(o.upfront).toBe(5_700_000);
    expect(o.depositPercent).toBeNull();
    expect(o.remaining).toBe(14_300_000);
    expect(o.repaymentMonths).toBe(12);
    expect(o.monthlyPayment).toBe(400_000);
  });

  it('Cash is the full price with nothing remaining', () => {
    const fin = normalizeFinancing({ methods: { cash: { enabled: true } } });
    const o = computeFinancingSummary(9_000_000, fin)[0];
    expect(o.method).toBe('cash');
    expect(o.upfront).toBe(9_000_000);
    expect(o.remaining).toBe(0);
  });
});

describe('financing: documents & verification', () => {
  it('seeds clearly-marked draft documents and flags them unverified', () => {
    const fin = normalizeFinancing({ methods: { tungaTaxi: { enabled: true } } });
    const o = computeFinancingSummary(10_000_000, fin).find((x) => x.method === 'tungaTaxi')!;
    expect(o.documents.length).toBeGreaterThan(0);
    expect(o.verified).toBe(false);
    expect(o.draft).toBe(true);
    expect(o.draftNotice).toBeTruthy();
    expect(o.disclaimer).toMatch(/not guaranteed/i);
  });

  it('keeps admin documents and marks them verified once confirmed', () => {
    const fin = normalizeFinancing({
      methods: { tungaTaxi: { enabled: true, documents: ['Custom doc'], verified: true, verifiedAt: '2026-01-02' } },
    });
    const o = computeFinancingSummary(10_000_000, fin).find((x) => x.method === 'tungaTaxi')!;
    expect(o.documents).toEqual(['Custom doc']);
    expect(o.verified).toBe(true);
    expect(o.draft).toBe(false);
    expect(o.verifiedAt).toBe('2026-01-02');
  });
});

describe('financing: server-side validation', () => {
  it('rejects a deposit percentage over 100', () => {
    expect(() => normalizeFinancing({ methods: { tungaTaxi: { enabled: true, depositPercent: 150 } } })).toThrow(
      FinancingValidationError
    );
  });

  it('rejects a negative upfront amount', () => {
    expect(() =>
      normalizeFinancing({ methods: { withoutBank: { enabled: true, upfrontAmount: -1 } } })
    ).toThrow(FinancingValidationError);
  });

  it('rejects a negative repayment period', () => {
    expect(() =>
      normalizeFinancing({ methods: { tungaTaxi: { enabled: true, repaymentMonths: -3 } } })
    ).toThrow(FinancingValidationError);
  });
});

describe('financing: admin API persistence & authorization', () => {
  let app: Express;
  beforeAll(async () => {
    app = await createApp();
  });

  it('blocks financing changes without admin login', async () => {
    const res = await request(app)
      .post('/api/cars')
      .send({ name: 'Blocked', category: 'suv', price: 1000, financing: { methods: { cash: { enabled: true } } } });
    expect(res.status).toBe(401);
  });

  it('persists per-method requirements and returns a public summary', async () => {
    const agent = request.agent(app);
    await agent.post('/api/admin/login').send({ password: process.env.ADMIN_PASSWORD || 'testpass' });

    const created = await agent.post('/api/cars').send({
      name: 'Financing API Car',
      category: 'suv',
      price: 57_000_000,
      year: 2024,
      location: 'Kigali',
      financing: {
        methods: {
          cash: { enabled: true },
          tungaTaxi: { enabled: true, documents: ['National ID'], verified: true, verifiedAt: '2026-02-01' },
          tungaIyawe: { enabled: false },
          withoutBank: { enabled: true, upfrontAmount: 5_000_000, repaymentMonths: 10 },
        },
      },
    });
    expect(created.status).toBe(201);
    const id = created.body.car.id;

    // The public listing carries the computed, enabled-only summary.
    const list = await request(app).get('/api/cars');
    const car = list.body.cars.find((c: { id: number }) => c.id === id);
    expect(car).toBeTruthy();
    expect(car.financingSummary.map((o: { method: string }) => o.method).sort()).toEqual([
      'cash',
      'tungaTaxi',
      'withoutBank',
    ]);

    const taxi = car.financingSummary.find((o: { method: string }) => o.method === 'tungaTaxi');
    expect(taxi.upfront).toBe(5_700_000);
    expect(taxi.documents).toEqual(['National ID']);
    expect(taxi.verified).toBe(true);

    // An invalid financial value is rejected on update too.
    const bad = await agent
      .put(`/api/cars/${id}`)
      .send({ financing: { methods: { tungaTaxi: { enabled: true, depositPercent: 150 } } } });
    expect(bad.status).toBe(400);

    await agent.delete(`/api/cars/${id}`);
  });
});
