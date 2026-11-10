# Owner approval and per-customer referrer compensation

## Business rule

Derrick Motors does not apply an automatic referral reward percentage. Derrick (the owner) verifies the customer's source and decides whether a referrer is entitled to compensation and what exact arrangement applies to that customer/deal.

The source must first be owner-approved on the Customer 360 record (`PATCH /api/customers/:id/owner-approval`, `sourceDecision: "approved"`). A commission case cannot be created until that source decision is approved. A referral-linked commission case also requires a purchase-confirmed, owner-approved showroom referral.

## Per-case compensation

After a commission case exists, only the owner can set its referrer terms using:

`PATCH /api/finance/cases/:id/owner-approval`

Payload options:

- No share: `{ "compensationType": "none", "agreementNote": "Owner-managed customer; no external referrer share" }`
- Percentage of net after showroom share: `{ "compensationType": "percentage_of_net", "sharePct": 35, "agreementNote": "Agreed with referrer" }`
- Fixed total RWF amount: `{ "compensationType": "fixed_total", "fixedAmountRwf": 150000, "agreementNote": "Agreed fixed amount" }`

`percentage_of_net` accrues per recorded commission receipt, after the showroom partner share for that receipt. `fixed_total` is paid as one payout when the expected commission amount has been fully received. Fixed amount must not exceed expected commission after showroom partner share.

No referrer payout is generated unless owner approval exists. Terms are frozen after the first receipt to prevent retroactive changes to accrued payouts; corrections require a separately audited adjustment workflow.

## Security and audit

- Employee/AI-entered source information is a proposal until owner-approved.
- Only an admin/owner session can approve source and compensation terms.
- Compensation approval is written to activity history.
- The old standard 10% setting is no longer used for newly created commission cases.
- Existing cases with the historical `standard_10_percent` value do not automatically create payouts unless an owner explicitly approves new terms.
