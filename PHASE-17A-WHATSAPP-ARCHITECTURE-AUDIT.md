# PHASE 17A — WHATSAPP ARCHITECTURE AUDIT

## 1. Current architecture

The existing WhatsApp integration is a single-number Meta WhatsApp Cloud API implementation.

Relevant files:
- `src/routes/whatsapp.ts`
- `src/services/whatsapp.ts`
- `src/db/whatsapp-inbox.ts`
- `src/db/whatsapp-ddl.ts`
- `src/db/whatsapp-schema.ts`
- `public/admin/index.html` and `public/admin/admin.js` for the WhatsApp Inbox screen

Current flow:
- Meta sends a webhook to `GET/POST /api/whatsapp/webhook`.
- `POST /webhook` verifies `X-Hub-Signature-256` when `WA_APP_SECRET` is configured.
- Inbound text messages are deduplicated by `wamid` using `whatsappInbox.hasWamid`.
- Messages are recorded in `whatsapp_messages`.
- `waAgentReply` rebuilds recent conversation history from the inbox and calls the AI agent.
- The AI reply is sent through the single configured `WA_PHONE_NUMBER_ID` and `WA_ACCESS_TOKEN`.
- Admin can view inbox messages through `/api/whatsapp/messages`, protected by `requireAdmin`.

## 2. Existing capabilities
- Webhook verification.
- HMAC signature validation.
- Inbound text message handling.
- Duplicate webhook event handling by `wamid`.
- Conversation history reconstruction.
- AI-assisted replies.
- Outbound text sending.
- Admin inbox viewing.
- Message recording and status.

## 3. Missing capabilities for individual employee numbers
- No employee-to-WhatsApp-number ownership model.
- No per-number Phone Number ID or WABA ID storage.
- No per-number webhook routing.
- No per-employee connection status.
- No number reassignment/offboarding workflow.
- No per-employee outbound identity.
- No per-number rate limiting or retry tracking.
- No conversation transfer audit trail.
- No employee-specific inbox filtering beyond the shared inbox.

## 4. Recommended architecture
Use the official Meta WhatsApp Business Platform / Cloud API. Each employee number should be a separate phone number under a business account, with its own Phone Number ID. A central webhook endpoint should identify the receiving number from the payload and route the conversation to the owning employee.

Do not attempt to integrate ordinary personal WhatsApp accounts through unsupported methods.

Recommended data model additions:
- `employee_whatsapp_numbers`: employee_id, phone_number_id, waba_id, display_number, status, verified_at, connected_by, disconnected_at.
- Extend `whatsapp_messages` with receiving `phone_number_id`, employee_id, conversation_id, and delivery status.
- Add conversation assignment and transfer audit records.

Credential security:
- Store tokens server-side only.
- Prefer Meta system user tokens scoped to the business account.
- Never expose tokens to the frontend.
- Rotate tokens on employee offboarding.

## 5. Hybrid AI design
Automatic mode:
- Answer approved routine questions using verified Derrick Motors data.
- Examples: available vehicles, specifications, published prices, availability when current, business hours, contact information.

Escalation mode:
- Transfer or recommend human handling for negotiations, loan approval, financial questions, commission/referral arrangements, complaints, purchase confirmation, delivery commitments, uncertain or conflicting information, and owner-only decisions.

Confidence and fallback:
- Use a confidence threshold for automated replies.
- If confidence is low or the topic is sensitive, escalate.
- AI must never invent inventory, prices, loan decisions, payments, or commitments.
- Human takeover must be explicit and auditable.

## 6. CRM conversation data flow
- Identify the receiving employee number from the webhook payload.
- Match the sender to an existing customer by phone/WhatsApp identity.
- Create a customer record only when no reliable match exists.
- Associate the conversation and messages with the responsible employee.
- Preserve the original WhatsApp number and message identity.
- Maintain unified customer communication history.
- Prevent duplicate customer records through phone normalization and matching.
- Record conversation transfers and internal notes with an audit trail.
- Preserve employee identity in every outgoing message.

## 7. Security and reliability risks
- Single-number token is shared across all inbound traffic.
- Webhook signature verification is optional when `WA_APP_SECRET` is unset.
- No replay protection is visible beyond `wamid` deduplication.
- No per-number rate limiting.
- No delivery status tracking.
- No retry handling for failed outbound messages.
- No employee-level access control for inbox messages.
- Confidential financial and referral information must not be exposed to employees.

## 8. UI/UX findings
The existing admin has a WhatsApp Inbox screen, but it is a single shared inbox. For individual numbers, the UI should support:
- Employee number selector.
- Connection status.
- Conversation inbox with unread counts.
- Customer profile panel.
- Message timeline.
- AI versus human response indicators.
- Human takeover.
- Conversation assignment and transfer.
- Internal notes.
- Search and filters.
- Failed message indicators.
- Mobile-responsive layout.

## 9. Test strategy
Proposed tests:
- Messages received on different employee numbers.
- Correct employee identification.
- Customer matching and new customer registration.
- Duplicate webhook events.
- Outbound messages from the correct employee number.
- Employee access restrictions.
- Employee suspension.
- AI routine responses.
- AI escalation.
- Human takeover.
- Failed messages and retries.
- Webhook security.

## 10. Implementation roadmap
- Phase 17B: Backend and number connection foundation.
- Phase 17C: CRM conversation routing and employee identity.
- Phase 17D: Hybrid AI and human escalation.
- Phase 17E: WhatsApp UI/UX redesign.
- Phase 17F: Integration testing and controlled rollout.

Dependencies:
- Meta Business Account and phone number verification.
- Secure token storage.
- Customer and employee schema extensions.
- Conversation routing and audit logging.

Risks:
- Meta approval and number verification delays.
- Webhook routing complexity.
- Duplicate customer records if matching is weak.
- Confidential data exposure if permissions are not enforced.

## 11. Required external services and costs
- Meta WhatsApp Business Platform / Cloud API.
- WhatsApp Business Account.
- Phone numbers for each employee.
- Meta app with webhook configuration.
- Secure server-side token storage.
- Optional message template approval for outbound messages outside the 24-hour window.

Exact costs depend on Meta's current pricing and the number of employee numbers.

## 12. Questions requiring owner decisions
1. Should every employee have their own WhatsApp number, or only selected employees?
2. Will Derrick Motors use official Meta Cloud API numbers for all employees?
3. Should AI automatically reply to all routine questions, or only after employee opt-in?
4. What confidence threshold should trigger escalation?
5. Should conversation transfers require owner approval?
6. Should internal notes be visible to all authorized staff or only the assigned employee and owner?
7. What retention period should apply to WhatsApp conversation history?
8. Should failed outbound messages be retried automatically or require manual review?

No code, database, credential, or production changes were made in this audit.
