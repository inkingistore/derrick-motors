# Roadmap

## Immediate (before any production WhatsApp onboarding)

- [ ] Provision `WA_TOKEN_ENCRYPTION_KEY(_ID/_KEYS_JSON)` in deployment secret manager.
- [ ] Backup production DB and run controlled token-encryption migration (`scripts/migrate-whatsapp-token-encryption.ts`).
- [ ] Validate decrypt/read/send paths against existing WhatsApp number records.
- [ ] Confirm Meta app config: webhook, permissions, embedded signup config, app review/submission as required.
- [ ] Run real test-number Embedded Signup (OTP/Meta UI) in a controlled environment.

## Production rollout

- [ ] Deploy approved release to Vercel with required env vars.
- [ ] Verify admin WhatsApp Settings, number connect/sync, webhook delivery, and template sync.
- [ ] Verify cron schedules/logs (including plan-supported frequencies).
- [ ] Validate consent/window/template/idempotency safeguards with live-safe test traffic.

## Cleanup / follow-up

- [ ] Decide long-term handling of tracked `data/db.sqlite` (keep as dev fixture vs move to explicit fixture path) without destructive history rewrite.
- [ ] Decide whether tracked `test-results/*` artifacts should remain as fixtures or be regenerated/managed differently.
- [ ] Clean up local root `tmp_*` scratch files (manual/local).
- [ ] Continue WhatsApp inbox UX hardening and operational monitoring.
