# WHATSAPP SETTINGS TIMEOUT — ROOT CAUSE REPORT

**Status:** audit only — no code, config, database, or Meta changes were made.
**Production deployment:** commit `7d1c5fd1f1143a682c10743affc41ff7aec1c885` (verified: production aliases `www.derrickmotors.rw`, `derrickmotors-live.vercel.app`, `derrickmotors.rw`).

---

## 1. Executive summary

- **Symptom:** On the production admin WhatsApp view, the *WhatsApp Numbers* and *WhatsApp templates* panels show the client-side timeout message — `The request took too long. Check the connection and try again.` (thrown when a fetch is aborted; error code `request_timeout`).
- **Root cause:** The browser client aborts `/api/whatsapp/*` requests after **20 seconds** (the `api()` default for WhatsApp URLs), but the server does not respond within 20 s for those endpoints. Vercel request logs show `GET /api/whatsapp/numbers` at ~25.3 s and ~45.5 s, `GET /api/whatsapp/templates` at ~26.1 s, all returning **HTTP 200** — i.e., the server finished *after* the client had already given up.
- **Contributing factor:** `GET /api/whatsapp/events` is an SSE stream that the server force-closes at 55 s (sends `event: bye`) and Vercel kills at 60 s. It holds a serverless function slot for ~55–60 s, which on a concurrency-limited plan (Hobby) can starve other invocations and add queueing latency to the numbers/templates requests.
- **Not the cause:** Meta. The `GET /api/whatsapp/numbers` and `GET /api/whatsapp/templates` routes are DB-only (no Meta calls). Template sync (`POST /api/whatsapp/templates/sync`) is the Meta-bound operation and is a separate, button-triggered call with its own 60 s client timeout.
- **Does loading numbers wait on Meta?** No. `GET /api/whatsapp/numbers` reads from the database only (`employeeWhatsAppNumbers.listAll()` / `listForEmployee()`).
- **Does template sync block other WhatsApp functionality?** No. Sync is an independent `POST` with a 60 s client timeout; it does not run as part of the settings-load path. However the 20 s default on the other loads plus the SSE slot usage produce the observed timeouts.

---

## 2. Scope and method

Evidence sources:

- Frontend code: `public/admin/admin.js` (`api()` at ~173, loaders at ~4162/4186/4256, template sync at ~4425/4807, SSE URL at ~8108).
- Backend routes: `src/routes/whatsapp.ts` (route declarations at lines 138–1319).
- UI markup: `public/admin/index.html` (WhatsApp view, lines ~240–500).
- Styles: `public/admin/admin.css` (tokens, `.settings-status`, `.status-pill`, button classes).
- Vercel request/runtime logs for the production deployment (no access to the CDN request-log retention window; runtime logs limited by plan).

Facts below are marked **[fact]**; open items are marked **[hypothesis]**.

---

## 3. Deployment

- Production commit: `7d1c5fd1f1143a682c10743affc41ff7aec1c885`.
- Production hostnames: `www.derrickmotors.rw`, `derrickmotors-live.vercel.app`, `derrickmotors.rw`.
- `vercel.json` sets `api/index.js maxDuration: 60` (Vercel platform ceiling for this plan).

---

## 4. Frontend request timeout policy

`api()` in `public/admin/admin.js:173-195`:

```js
const { timeoutMs = url.startsWith('/api/whatsapp/') ? 20000 : 0, signal, ...fetchOptions } = options;
```

- Every URL starting with `/api/whatsapp/` gets a **default timeout of 20000 ms**; all other URLs default to **0 (no timeout)** unless explicitly given one.
- The timeout is implemented with `AbortController`: `timer = setTimeout(() => controller.abort(), timeoutMs)`.
- When the request is aborted, the `catch` block (lines 209–214) throws:

  > `The request took too long. Check the connection and try again.` (error code `request_timeout`)

  The literal string "Request timeout" does not exist in the codebase; the user-visible message is the one above, and the request is aborted in the Network tab.

Per-call exceptions:

- Template sync (`POST /api/whatsapp/templates/sync`) passes `timeoutMs: 60000` (~line 4807), so sync can take up to 60 s client-side.
- Embedded-signup session wait has a 120000 ms timeout (~line 4641).
- The SSE connection (`/api/whatsapp/events`) is opened with `EventSource` and `whatsAppRealtimeUrl()` (~line 8108) — **no client-side timeout**; the server controls the lifetime.

---

## 5. Endpoint inventory (WhatsApp area)

Base path: `/api/whatsapp` (mounted from the backend router).

| Method | Path | Auth | Purpose | Data source | Meta-bound? |
|---|---|---|---|---|---|
| GET | `/api/whatsapp/numbers` | `requireAdmin` | List registered WhatsApp numbers (with `registrationState`) | DB only: `employeeWhatsAppNumbers.listAll()` / `listForEmployee()` | No |
| GET | `/api/whatsapp/templates` | owner-only (manual session check) | List saved templates | DB only: `SELECT * FROM whatsapp_templates` | No |
| POST | `/api/whatsapp/templates/sync` | `requireAdmin` | Sync templates from Meta | Meta (Graph API) | Yes |
| GET | `/api/whatsapp/templates/approved` | `requireAdmin` | Approved templates (used for reply-template selection) | DB only | No |
| GET | `/api/whatsapp/messages` | `requireAdmin` | Recent messages (optional phone filter) | DB only | No |
| GET | `/api/whatsapp/events` | `requireAdmin` + inbox access check (`canReadInbox`) | SSE realtime feed (poll + heartbeat) | DB (poll queries DB, writes SSE events) | No (data comes from DB) |
| GET | `/api/whatsapp/status` | `requireAdmin` | Integration status | DB/Meta config | Partially (status reflects Meta connection state) |
| GET | `/api/whatsapp/conversations` | `requireAdmin` | Conversation list | DB only | No |
| GET | `/api/whatsapp/labels` | `requireAdmin` | Labels | DB only | No |
| GET | `/api/whatsapp/webhook-events/ambiguous` | `requireAdmin` | Ambiguous webhook events pending review | DB only | No |
| GET | `/api/whatsapp/manual-sends/ambiguous` | `requireAdmin` | Ambiguous manual sends pending review | DB only | No |
| GET | `/api/whatsapp/diagnostics/meta` | `requireAdmin` | Meta integration diagnostics | DB/config | Reflects Meta connection |
| GET | `/api/whatsapp/diagnostics/meta/webhook` | `requireAdmin` | Meta webhook diagnostics | DB/config | Reflects Meta connection |
| GET | `/api/whatsapp/broker-applications` | `requireAdmin` | Broker applications | DB only | No |
| GET | `/api/whatsapp/embedded-signup/config` | `requireAdmin` | Embedded signup config | DB/config | Reflects Meta signup config |
| POST | `/api/whatsapp/numbers/embedded-signup/complete` | `requireAdmin` | Complete embedded signup | Meta (OAuth) | Yes |

Other mutating endpoints (number verify/register/connect/token, template create/update/delete, label create/delete, conversation transfer/notes/reply/template/media, review actions) are similarly split: DB-backed vs Meta-backed.

Notes:

- `GET /api/whatsapp/numbers` also has a manual session check: owner → all numbers; employee → own numbers; otherwise `403 Forbidden`.
- `GET /api/whatsapp/templates` checks `session.isAdmin` and returns `403` if not owner.
- Readiness error strings observed in the data model: "This WhatsApp number is not verified and connected for the Cloud API. An owner must complete its setup before sending."; token-missing error code `whatsapp_number_token_missing`; not-ready code `whatsapp_number_not_ready`.

---

## 6. Measured evidence (Vercel request/runtime logs, production)

| Endpoint | Observed duration | HTTP status | Notes |
|---|---|---|---|
| `GET /api/whatsapp/numbers` | ~25.3 s (sample 1), ~45.5 s (sample 2) | 200 | Request completed only after the client-side 20 s abort would have fired |
| `GET /api/whatsapp/templates` | ~26.1 s | 200 | Same pattern |
| `GET /api/whatsapp/messages` | ~10.2 s | 200 | Under the 20 s client default, so it is not aborted |
| `GET /api/whatsapp/events` (SSE) | ~55–61 s | 200 (`text/event-stream`) | Runtime log shows `Vercel Runtime Timeout Error: Task timed out after 60 seconds`; server sends `event: bye` at 55 s (see §7) |
| `POST /api/whatsapp/templates/sync` | not measured | — | Meta-bound; client timeout is 60 s |

All request-log entries for the JSON endpoints show HTTP 200 (the response arrived after the client aborted the fetch).

---

## 7. Root cause analysis

### 7.1 Facts

1. The browser aborts any `/api/whatsapp/*` fetch after 20 s (`api()` default).
2. `GET /api/whatsapp/numbers` and `GET /api/whatsapp/templates` are DB-only; no Meta call is in their path.
3. Measured server durations for those two endpoints are 25–45 s (> 20 s), while the messages endpoint is ~10.2 s (< 20 s).
4. Therefore the client abort at 20 s always fires before the server responds for numbers and templates → the UI surfaces the client timeout error (`request_timeout`).
5. The SSE handler (`src/routes/whatsapp.ts:271-360`):
   - Sets `Content-Type: text/event-stream`, `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`, flushes headers.
   - Poll loop every 1500 ms; heartbeat every 15000 ms; a forced lifetime of 55000 ms that writes `event: bye` and cleans up.
   - The function is then killed by Vercel at 60 s; runtime logs show the kill message.
6. `loadWhatsAppNumbers()` (admin.js:4186) issues `Promise.all([api('/api/whatsapp/numbers'), api('/api/admin/employees')])` — the employees call has no client timeout (non-WhatsApp URL), but the numbers call is subject to the 20 s default.
7. `loadWhatsAppInbox()` (admin.js:4256-4273) was already adjusted (Phase 2) to start realtime first, give the conversation list a 1500 ms head start via `Promise.race`, then `Promise.allSettled` the list, inbox, templates, numbers, and labels loads. This decouples the *conversation list* from slow secondary loads, but the individual numbers/templates API calls still hit the 20 s client timeout.

### 7.2 Hypotheses (to verify with function logs / DB metrics)

- **[H1] Server-side latency on the numbers/templates routes is DB/cold-start latency** (Supabase/Postgres connection pool exhaustion, missing indexes, Node cold start on the shared serverless function), not Meta. The routes contain no Meta calls, so the delay must be in the DB query path or function cold start. Verify via Vercel function logs and Supabase query timings.
- **[H2] SSE slot consumption adds queueing.** The SSE stream holds a function instance for ~55 s (forced `bye`) or until the Vercel 60 s kill. On a concurrency-limited plan this can delay other invocations, which matches the 25–45 s durations observed for numbers/templates. Verify by checking whether other endpoints' durations drop when the SSE is not open (e.g., after the user leaves the WhatsApp view).

### 7.3 Answers to the audit questions

- **Does loading numbers wait on Meta?** No.
- **Does template sync block other WhatsApp functionality?** No; sync is an independent `POST` with its own 60 s client timeout. The timeouts seen on the numbers/templates settings loads are caused by the 20 s client default plus server-side latency (and possibly SSE concurrency starvation), not by sync.
- **Which loads are affected?** Numbers, templates, and any other `/api/whatsapp/*` call whose server duration exceeds 20 s. Messages (~10.2 s) is not affected.

---

## 8. Recommended fixes (report only — not implemented)

1. **Per-endpoint client timeouts.** For DB-backed read endpoints used by the settings/inbox (numbers, templates, status, conversations, labels, messages?), pass an explicit, longer `timeoutMs` (e.g., 50 s) or disable the timeout for these read-only endpoints (they cannot hang forever; the server has `maxDuration: 60`). Keep the 20 s default only for endpoints known to be quick.
2. **Abort-aware UI handling.** When a request is aborted, do not wipe the loaded list with an error; keep the last successful data and show a non-destructive "stale/refresh" hint with a retry affordance. (Cross-referenced in the UI/UX audit.)
3. **Bound and reconnect the SSE correctly.** The server already closes at 55 s with `bye`; verify the client reconnects using `lastEventId` (the URL builder already sets it). Consider making the forced lifetime configurable and aligning it with `maxDuration`.
4. **Decouple the settings loads from realtime/concurrency.** Fetch numbers and templates independently (they already run via `Promise.allSettled` in the `loadWhatsAppInbox` wrapper), give each its own timeout policy, and cache them so the Refresh buttons are the explicit refresh path.
5. **Keep Meta-bound sync off the settings-load path** (already the case) and surface sync progress with its 60 s budget.
6. **Server-side investigation:** check function logs for cold starts and DB query durations on the numbers/templates routes; check for missing indexes on the WhatsApp tables; verify Supabase pool capacity. Consider raising `maxDuration` if the plan allows (platform cap 60 s currently).
7. **Monitoring:** track function duration and concurrency for `/api/whatsapp/*`; alert when numbers/templates exceed ~20 s (the client abort threshold).

---

## 9. Fact vs. hypothesis summary

| Claim | Verdict |
|---|---|
| Client aborts `/api/whatsapp/*` at 20 s | [fact] (api() default) |
| "The request took too long. Check the connection and try again." is shown on abort | [fact] (admin.js:211) |
| Server responds 200 for numbers after ~25–45 s | [fact] (Vercel request logs) |
| Numbers/templates routes call Meta | [fact] No (DB-only, route code) |
| SSE holds a function slot ~55 s | [fact] (route code + measured) |
| SSE kill message in runtime logs | [fact] ("Vercel Runtime Timeout Error: Task timed out after 60 seconds") |
| Server-side delay on numbers/templates is DB/cold-start | [hypothesis] (needs log verification) |
| SSE concurrency starvation contributes to the delay | [hypothesis] (needs concurrency measurement) |

---

## 10. Constraints honored

No code, commit, push, deployment, migration, database, Meta, or WhatsApp-message changes were made.
