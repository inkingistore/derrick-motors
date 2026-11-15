# External Scheduler Setup — Derrick Motors (Vercel Hobby plan)

## Decision

Vercel Hobby only supports daily cron schedules. The WhatsApp distribution recovery
(`*/10`) and inbound webhook recovery (`*/1`) crons require sub-daily execution.
Rather than upgrading Vercel, an external scheduler calls the existing HTTPS cron
endpoints with `Authorization: Bearer <CRON_SECRET>`.

The Vercel cron entries in `vercel.json` are **retained** as a fallback; the
external scheduler is the primary trigger. Do not remove them until the external
scheduler is verified.

## Endpoints (GET, Bearer-token authenticated)

| Job | Endpoint | Interval | Purpose |
|---|---|---|---|
| WhatsApp distribution recovery | `GET https://www.derrickmotors.rw/api/cron/whatsapp-distribution` | Every 10 minutes | Resume QUEUED rows, apply consent/24h-window/template checks, atomic claim, AMBIGUOUS handling |
| WhatsApp webhook recovery | `GET https://www.derrickmotors.rw/api/cron/whatsapp-webhook-events` | Every 1 minute | Process durably queued inbound webhook events (up to 10 per run) |

Charging (`/api/cron/charging`, daily 01:00 UTC) and discovery (`/api/cron/discovery`,
daily 02:00 UTC) remain on Vercel's daily Hobby cron.

## Authentication

- Header: `Authorization: Bearer <CRON_SECRET>`
- The secret is **never** passed in query strings, URLs, logs, or source code.
- The `?secret=` query parameter has been removed from `isAuthorized()` (security hardening).
- In development (no `CRON_SECRET` set), routes remain callable for local testing.

## Scheduler options evaluated

| Option | Pros | Cons | Verdict |
|---|---|---|---|
| **cron-job.org** (recommended) | Free tier, reliable, supports 1-min intervals, custom headers, execution history, email alerts on failure, no code changes needed | Third-party dependency; free tier has limits on number of jobs | **Recommended for current setup** |
| GitHub Actions (scheduled workflow) | Already in GitHub ecosystem, version-controlled | Minimum interval is 5 minutes (not 1-min), runs on shared runners with delays, requires a workflow file in the repo | Suitable for the 10-min distribution job only; not for 1-min webhook recovery |
| EasyCron | Supports 1-min, custom headers, failure alerts | Free tier limited; less widely used | Viable alternative |
| UptimeRobot | Free, monitors uptime | Not designed for cron execution; interval too coarse | Not suitable |
| Self-hosted (cron on a VPS) | Full control, no third-party | Requires maintaining a server; adds operational burden | Overkill for current scale |

**Recommendation:** Use **cron-job.org** for both jobs. It is free, supports 1-minute intervals, allows custom `Authorization` headers, provides execution history and failure notifications, and requires no code or infrastructure changes.

## Setup instructions (cron-job.org)

1. Create an account at https://cron-job.org.
2. Create two cron jobs:

   **Job 1 — WhatsApp Distribution Recovery**
   - URL: `https://www.derrickmotors.rw/api/cron/whatsapp-distribution`
   - Schedule: Every 10 minutes (`*/10 * * * *`)
   - Method: GET
   - Headers: `Authorization: Bearer <CRON_SECRET>`
   - Timeout: 60 seconds
   - Enable "Notify on failure" (email)

   **Job 2 — WhatsApp Webhook Recovery**
   - URL: `https://www.derrickmotors.rw/api/cron/whatsapp-webhook-events`
   - Schedule: Every 1 minute (`* * * * *`)
   - Method: GET
   - Headers: `Authorization: Bearer <CRON_SECRET>`
   - Timeout: 60 seconds
   - Enable "Notify on failure" (email)

3. Verify both jobs show successful (200) executions in the cron-job.org dashboard.
4. Cross-check the application's monitoring endpoint: `GET /api/cron/status` (with Bearer token) returns last-run records.

## Monitoring

### Application-side (implemented)

- Each cron invocation records a `CronRunRecord` in the `settings` table (k/v, no new DDL):
  - `route`, `status` (success/failure), `startedAt`, `finishedAt`, `durationMs`, `error` (on failure), `trigger`.
- `GET /api/cron/status` (Bearer-authenticated) returns the last run for all four routes.
- `GET /api/health` includes a `cron` field with last-run summary (status, finishedAt, durationMs) for all routes — public, no secrets.

### Missed-run detection

- The external scheduler (cron-job.org) provides execution history and failure notifications.
- The application's `cron.last_run.<route>` records show the last successful/failed invocation.
- If `finishedAt` is older than 2× the expected interval, the run is considered missed.
- Recommended: set up an alert (email or webhook) when a cron job fails or is overdue.

### Overlapping execution prevention

- The distribution recovery uses atomic queue claiming (`vehicleRequestDistributions.claim`) — concurrent invocations cannot double-send.
- The webhook recovery processes up to 10 events per run with leases; expired leases become AMBIGUOUS (never auto-replayed).
- Both endpoints are idempotent: re-running them on the same data produces the same result without duplication.

## Owner actions required (not yet executed)

1. Create the two cron-job.org jobs as described above.
2. Verify successful executions in the cron-job.org dashboard.
3. Verify `GET /api/cron/status` returns recent runs.
4. Confirm `GET /api/health` includes cron last-run data.
5. Do **not** remove the Vercel cron entries from `vercel.json` until the external scheduler is verified.

## Code changes made (this session)

- `src/routes/cron.ts`: Removed `?secret=` query-string authentication (security hardening). Added `recordCronRun` calls to all four handlers. Added `GET /api/cron/status` monitoring endpoint.
- `src/services/cron-status.ts`: New module — durable cron run recording in the existing `settings` table.
- `src/routes/health.ts`: Added `cron` field with last-run summary.
- `src/tests/cron-routes.test.ts`: New test file — 21 tests covering unauthorized, query-string rejection, authorized, repeated, concurrent, and monitoring.

## Test results

- `npm run typecheck`: PASS
- `npm run build`: PASS
- `npx vitest run src/tests/cron-routes.test.ts src/tests/health.test.ts`: 23/23 PASS

**Waiting for your approval before activating the external scheduler.** No scheduler has been configured; no production changes beyond the code commit above. No real WhatsApp messages were sent.
