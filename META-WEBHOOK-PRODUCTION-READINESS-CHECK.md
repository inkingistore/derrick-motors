# META WEBHOOK AND PRODUCTION READINESS FINAL CHECK

## 1. Webhook endpoint availability
The public webhook endpoint is reachable:
- `https://www.derrickmotors.rw/api/whatsapp/webhook` returns `403 Forbidden` when called without valid Meta verification parameters.
- This confirms the route is deployed and responding.

## 2. Webhook security
Implemented:
- `GET /api/whatsapp/webhook` validates `hub.mode`, `hub.verify_token`, and returns `hub.challenge`.
- `POST /api/whatsapp/webhook` validates `X-Hub-Signature-256` using `WA_APP_SECRET`.
- Raw request body is preserved through Express `verify`.
- Invalid signatures are rejected with HTTP 403.
- Duplicate inbound messages are deduplicated by `wamid`.

Limitation:
- Signature verification is optional when `WA_APP_SECRET` is not configured. In that case a warning is logged, but the webhook still processes requests.

## 3. Meta event subscriptions
The code currently processes:
- Inbound text messages.
- Message IDs and phone number IDs.

It does **not** process `statuses` updates. Meta delivery status updates are not persisted.

Required Meta subscription:
- `messages` (covers inbound messages and status updates in the same payload).

## 4. Multi-number routing
- Each inbound payload can include `metadata.phone_number_id`.
- The service resolves the receiving number through `employeeWhatsAppNumbers.getByPhoneNumberId`.
- Outbound `sendText` accepts an optional Phone Number ID.
- Conversation identity stores `phone_number_id` and `employee_id`.
- Token handling remains global (`WA_ACCESS_TOKEN`), which is acceptable if all numbers belong to the same Meta app.

## 5. Deployment readiness
- Express route is registered at `/api/whatsapp`.
- Vercel-compatible raw-body handling is implemented.
- Environment variables are documented.
- Cron endpoint exists for queue recovery.
- Persistent database is required for multi-number and conversation state.

## 6. Unresolved blockers
1. Meta webhook status updates are not persisted.
2. Template approval is not synchronized with Meta.
3. Queue concurrency and stale-job recovery are not fully verified.
4. Real PostgreSQL verification is incomplete.
5. Employee WhatsApp permission matrix is limited.
6. Admin UI lacks manual reply, transfer history, and handling-status controls.
7. Live Meta verification has not been performed.

## 7. Files and routes inspected
- `src/app.ts`
- `src/routes/whatsapp.ts`
- `src/services/whatsapp.ts`
- `src/db/whatsapp-inbox.ts`
- `src/db/whatsapp-ddl.ts`
- `src/db/whatsapp-schema.ts`
- `src/db/employee-whatsapp-numbers.ts`
- `src/db/whatsapp-conversations.ts`

## 8. Confirmation
No live Meta APIs were called. No WhatsApp messages were sent. No production data was modified. No deployment, commit, or push was performed.
