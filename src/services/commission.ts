export interface CommissionBreakdown {
  grossCommissionRwf: number;
  showroomPartnerSharePercent: number;
  showroomPartnerShareRwf: number;
  derrickRetainedAfterShowroomRwf: number;
  referrerRewardPercentOfRetained: number;
  referrerRewardRwf: number;
  derrickNetRwf: number;
  currency: 'RWF';
}

/**
 * Derrick Motors commission rules (owner-confirmed):
 * - Showroom partner share is 20% of commission.
 * - Referrer reward is 10% of the net commission Derrick Motors retains after
 *   the showroom partner's share.
 *
 * All amounts are integer RWF. This is a pure calculation; it does not approve
 * or record a payout.
 */
export function calculateCommission(grossCommissionRwf: number): CommissionBreakdown {
  const gross = Math.max(0, Math.round(Number(grossCommissionRwf) || 0));
  const showroomPartnerShareRwf = Math.round(gross * 0.2);
  const derrickRetainedAfterShowroomRwf = gross - showroomPartnerShareRwf;
  const referrerRewardRwf = Math.round(derrickRetainedAfterShowroomRwf * 0.1);
  const derrickNetRwf = derrickRetainedAfterShowroomRwf - referrerRewardRwf;
  return {
    grossCommissionRwf: gross,
    showroomPartnerSharePercent: 20,
    showroomPartnerShareRwf,
    derrickRetainedAfterShowroomRwf,
    referrerRewardPercentOfRetained: 10,
    referrerRewardRwf,
    derrickNetRwf,
    currency: 'RWF',
  };
}
