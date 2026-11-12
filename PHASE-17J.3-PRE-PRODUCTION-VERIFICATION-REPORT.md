# PHASE 17J.3 — PRE-PRODUCTION VERIFICATION REPORT

## End-to-end flow
The implemented flow is:
1. Create vehicle request.
2. Select approved brokers.
3. Select one WhatsApp sending number.
4. Validate broker opt-in and opt-out.
5. Check the 24-hour service window using the last inbound WhatsApp message.
6. Validate an approved template outside the 24-hour window.
7. Mark eligible recipients as QUEUED.
8. Process queued recipients in the background.
9. Record delivery status or failure.
10. Retry failed recipients without resending successful ones.

The flow is connected and functional in local tests.

## Database compatibility audit
- New DDL uses standard constructs already present in the project.
- `vehicle_request_distributions` has a unique constraint on `(request_id, broker_customer_id)`.
- Foreign keys reference `vehicle_requests`, `customers`, and `employee_whatsapp_numbers`.
- SQLite and pg-mem execution pass.
- Real PostgreSQL verification is still pending.

## Queue and cron audit
- Queued jobs persist in the database.
- A cron endpoint can resume queued jobs after restart.
- Stale-job recovery is limited: queued jobs remain queued until processed.
- Concurrent worker protection is not implemented; two workers could attempt the same queued recipient.
- Retry is manual through the retry endpoint.
- Successful recipients are not resent because their status is no longer QUEUED.

## WhatsApp policy audit
- The 24-hour window is based on the last inbound message.
- Opt-in and opt-out are enforced before sending.
- Template status is checked locally against `whatsapp_templates`.
- There is no free-form fallback outside the 24-hour window.
- Template approval is not verified against Meta; local status is trusted.

## Tests and build
- Full Vitest suite: 43 files, 709 tests passed.
- `tsc --noEmit`: passed.
- `npm run build`: passed.

## Remaining requirements before real-world use
1. Add concurrency protection for queued recipients.
2. Add stale-job recovery and backoff.
3. Verify templates against Meta.
4. Add dedicated tests for 24-hour window, opt-out, templates, retries, and concurrency.
5. Verify all new DDL against a real PostgreSQL instance.
6. Perform live Meta delivery testing with a safe test number.

No commit, push, deploy, or production data changes were made.
