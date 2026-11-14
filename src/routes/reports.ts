import { Router } from 'express';
import { db } from '../db';
import { sql } from '../db/connection';
import { requireAdmin } from '../middleware/require-admin';

export const reportsRouter = Router();

/**
 * A deliberately aggregate-only reporting surface. Viewer employees have
 * reports.read, not access to customer/lead/finance detail endpoints. Never
 * return names, phone numbers, bank details, referral agreements or notes here.
 */
reportsRouter.get('/', requireAdmin, async (_req, res) => {
  const [cars, leads, customers, loans, referrals, financeSummary, financeCases, payouts] = await Promise.all([
    db.cars.all(),
    db.leads.all(),
    sql.all<{ status: string }>(`SELECT status FROM customers WHERE archived_at IS NULL`),
    sql.all<{ status: string }>(`SELECT status FROM loan_applications WHERE archived_at IS NULL`),
    sql.all<{ status: string }>(`SELECT status FROM customer_referrals WHERE archived_at IS NULL`),
    sql.get<Record<string, number>>(`SELECT
      COALESCE((SELECT SUM(amount_rwf) FROM commission_receipts),0) AS received_rwf,
      COALESCE((SELECT SUM(expected_commission_rwf) FROM commission_cases WHERE status IN ('expected','partially_received')),0) AS expected_rwf,
      COALESCE((SELECT SUM(amount_rwf) FROM commission_payouts WHERE payout_type='showroom_partner' AND status IN ('pending','approved')),0) AS partner_payable_rwf,
      COALESCE((SELECT SUM(amount_rwf) FROM commission_payouts WHERE payout_type='referrer_reward' AND status IN ('pending','approved')),0) AS referrer_payable_rwf,
      COALESCE((SELECT SUM(amount_rwf) FROM commission_receipts),0)
        - COALESCE((SELECT SUM(amount_rwf) FROM commission_payouts WHERE status IN ('pending','approved','paid')),0) AS net_after_payouts_rwf,
      COALESCE((SELECT SUM(CASE WHEN COALESCE(c.expected_commission_rwf,0) > COALESCE((SELECT SUM(r.amount_rwf) FROM commission_receipts r WHERE r.case_id=c.id),0) THEN COALESCE(c.expected_commission_rwf,0) - COALESCE((SELECT SUM(r.amount_rwf) FROM commission_receipts r WHERE r.case_id=c.id),0) ELSE 0 END) FROM commission_cases c WHERE c.status IN ('expected','partially_received')),0) AS outstanding_expected_rwf`),
    sql.all<{ status: string }>(`SELECT status FROM commission_cases WHERE archived_at IS NULL`),
    sql.all<{ status: string }>(`SELECT status FROM commission_payouts`),
  ]);

  res.json({
    cars: cars.map((car) => ({ price: car.price, range: car.range, category: car.category, brand: car.brand })),
    leads: leads.map((lead) => ({ at: lead.at, interest: lead.interest })),
    customers: customers.map((row) => ({ status: row.status })),
    loans: loans.map((row) => ({ status: row.status })),
    referrals: referrals.map((row) => ({ status: row.status })),
    financeSummary: { summary: financeSummary || {} },
    financeCases: { cases: financeCases.map((row) => ({ status: row.status })) },
    payouts: { payouts: payouts.map((row) => ({ status: row.status })) },
  });
});
