# Team Workflow

## Branching / safety

- Work on a clear branch; this consolidation targets `main` only with explicit user approval.
- Do not force-push or rewrite history.
- Do not discard unrelated working-tree changes.
- Never commit `.env*`, secrets, production DB dumps, or real tokens/OTP codes.

## Before commit

- Review `git status` and diffs; confirm no secrets/temp files are staged.
- Run relevant checks:
  - `npx tsc --noEmit`
  - `npm run build`
  - `npm test` / targeted Vitest suites
  - `npm run test:e2e` when UI/E2E affected
- Keep DB changes additive; production migrations require backup + explicit approval.

## Commit / PR

- Use small, coherent commits with factual messages.
- Include docs when behavior/config/operations change.
- PR/commit description should list: what changed, verification run, risks, and manual/prod follow-ups.

## Production changes

- No production deploy/migration without explicit approval.
- Provision secrets in secret manager only.
- Validate after deploy (webhooks, cron, WhatsApp send/read paths, admin flows).
- If a send outcome is ambiguous, do not auto-resend; inspect logs/Meta delivery evidence first.
