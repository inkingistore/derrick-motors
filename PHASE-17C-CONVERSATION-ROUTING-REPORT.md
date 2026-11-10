# PHASE 17C — CONVERSATION ROUTING & CRM IDENTITY REPORT

## Implemented

### Conversation identity
- Added `whatsapp_conversations` and `whatsapp_conversation_notes` tables.
- Extended `whatsapp_messages` with `conversation_id`.
- `whatsappInbox.record()` now finds or creates a conversation for the customer phone, receiving number, and employee.
- Original message IDs (`wamid`) are preserved.

### Employee ownership
- Conversations store `employee_id`.
- Conversations are scoped to the owning employee for non-owner access.
- Owner can list and view all conversations.
- Conversation transfers are recorded in `activity_events`.
- Internal notes are stored separately and only returned through authenticated conversation access.

### Multiple employee numbers
- Receiving `phone_number_id` is stored on the message and conversation.
- A customer may have multiple conversations across different employee numbers.
- Conversations are not silently merged.

### Outbound identity
- `sendText()` accepts an optional sender Phone Number ID.
- `handleWebhook()` resolves the registered employee number and uses it for replies.
- Suspended employees do not receive AI replies.

### Security
- Conversation list and detail endpoints enforce owner or assigned-employee access.
- Transfers are owner-only.
- Internal notes are only returned to authorized users.
- Cross-employee access is rejected.

## Tests and build
- Full Vitest suite: 39 files, 689 tests passed.
- `tsc --noEmit`: passed.
- `npm run build`: passed.

## Remaining work
- Add dedicated tests for conversation routing, transfer history, and internal note privacy.
- Build UI for conversation assignment and notes.
- Perform live Meta webhook verification with real credentials.

No commit, push, deploy, or production data changes were made.
