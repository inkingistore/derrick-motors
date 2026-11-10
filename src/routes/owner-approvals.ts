import { Router, type Request, type Response, type NextFunction } from 'express';
import { requireAdmin } from '../middleware/require-admin';
import { sql } from '../db/connection';

/** Consolidated owner-only queue. Decisions remain in their domain routes. */
export const ownerApprovalsRouter = Router();
ownerApprovalsRouter.get('/', requireAdmin, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const session = (req as any).session || {};
    if (!session.isAdmin) return void res.status(403).json({ error: 'Owner access required' });
    const [customers, commissionCases, referrals, loans] = await Promise.all([
      sql.all(`SELECT id,public_id,name,phone,source_type,source_name,referrer_name,referrer_phone,
        source_review_status,showroom_help_required,showroom_help_approved_at,created_at
        FROM customers WHERE archived_at IS NULL AND
        (source_review_status='pending' OR showroom_help_approved_at IS NULL)
        ORDER BY created_at ASC LIMIT 100`),
      sql.all(`SELECT cc.id,cc.public_id,cc.customer_id,cc.vehicle_description,cc.expected_commission_rwf,
        cc.partner_share_pct,cc.referrer_name,cc.referrer_phone,cc.owner_approved_at,c.name AS customer_name
        FROM commission_cases cc JOIN customers c ON c.id=cc.customer_id
        WHERE cc.archived_at IS NULL AND cc.owner_approved_at IS NULL ORDER BY cc.created_at ASC LIMIT 100`),
      sql.all(`SELECT r.id,r.public_id,r.customer_id,r.dealer_id,r.status,r.referral_code,r.created_at,
        c.name AS customer_name,d.name AS dealer_name FROM customer_referrals r
        JOIN customers c ON c.id=r.customer_id JOIN dealers d ON d.id=r.dealer_id
        WHERE r.archived_at IS NULL AND r.status IN ('accepted','visit_confirmed','purchase_confirmed')
        ORDER BY r.updated_at DESC LIMIT 100`),
      sql.all(`SELECT l.id,l.public_id,l.customer_id,l.bank_name,l.vehicle_description,l.status,
        l.requested_amount_rwf,l.approved_amount_rwf,l.updated_at,c.name AS customer_name
        FROM loan_applications l JOIN customers c ON c.id=l.customer_id
        WHERE l.archived_at IS NULL AND l.status IN ('approved','rejected','disbursed')
        ORDER BY l.updated_at DESC LIMIT 100`),
    ]);
    res.json({ approvals: { customers, commissionCases, referrals, loans }, counts: {
      customers: customers.length, commissionCases: commissionCases.length,
      referrals: referrals.length, loans: loans.length,
    } });
  } catch (error) { next(error); }
});
