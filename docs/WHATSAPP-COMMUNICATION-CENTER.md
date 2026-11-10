# WhatsApp Communication Center — Phase 6 foundation

## Scope

This implementation uses the existing Meta WhatsApp Business Cloud API integration. It does not attempt to read a personal WhatsApp account or bypass Meta's supported APIs.

## Delivered

- Added an additive `whatsapp_messages` table with message ID deduplication, phone, direction, type, body, delivery status, optional customer link, and timestamp.
- Incoming and outgoing text messages are persisted from the existing webhook flow.
- Webhook message IDs are checked before AI processing to reduce duplicate replies on Meta webhook retries.
- AI conversation context is rebuilt from durable message history instead of a process-local Map, so serverless restarts do not erase recent context.
- Added authenticated admin endpoints for integration status and recent message history.
- Added an owner-only WhatsApp Inbox view in Admin with connection status, recent messages, and phone filter.
- Added AI guardrails: the assistant cannot confirm referral attribution, showroom assignment/visit, loan approval, purchase, commission share, or payment receipt. Those require owner verification.
- Existing webhook signature verification remains in place. Configure `WA_APP_SECRET`; the status view exposes whether signature verification is active.

## Access

The WhatsApp status and message-history endpoints use `requireAdmin`. Employee inbox access is intentionally not enabled yet because messages are not yet filtered by customer assignment. Do not expose all customer conversations to employees until per-customer authorization is implemented.

## Limitations / next work

- Only text messages are currently handled; media, templates, interactive messages, delivery/read status webhooks, and attachments are not yet implemented.
- The inbox currently shows a chronological message table, not a real-time chat composer. A reply composer must be added with a customer/phone authorization and WhatsApp 24-hour messaging-window/template rules.
- The current AI auto-reply flow remains for general vehicle questions. High-impact decisions are explicitly disallowed by the system prompt and must go through Owner Approval.
- Personal WhatsApp is not connected. Only the official configured Meta Cloud API number is supported.
- Full TypeScript build and Vitest were not run because this workspace does not have the project's dependencies installed (`@types/node` is missing).
