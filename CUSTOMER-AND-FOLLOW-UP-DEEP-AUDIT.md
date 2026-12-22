# Customer & Follow-up Deep Audit

Date: 2026-03-22 (Africa/Kigali)
Scope: read-only code/UI audit of Customers and Follow-up Center. No implementation code changed. No production/staging DB writes/migrations, no Meta calls, no PIN submissions, no WhatsApp messages, no recovery actions. No tokens, encrypted tokens, PINs, OAuth codes, request bodies, message content, ciphertext, or customer PII are included.

## Evidence (primary)
- Backend: `src/db/customers.ts`, `src/routes/customers.ts`, `src/services/customer-types.ts`, `src/db/work.ts`, `src/routes/tasks.ts`, `src/services/followup-reminders.ts`, `src/index.ts`, `src/config.ts`, `src/db/activity.ts` (referenced), `src/routes/whatsapp.ts`, `src/routes/vehicle-requests.ts`, `src/routes/loans.ts`, `src/routes/contracts.ts`, `src/routes/leads.ts`.
- Admin UI: `public/admin/index.html` (Customers `#view-customers`, Follow-up Center `#view-tasks`), `public/admin/admin.js` (customer directory/create/assign/archive/owner-review, dashboard follow-up widgets), `public/admin/followup-center.js` (Follow-up Center tabs/filters/create/actions/Kigali time handling).
- Screenshots (local, captured 2026-03-22): `shots/customers-desktop.png` (1280x1486), `shots/tasks-desktop.png` (1280x1681), `shots/customers-mobile.png` (390x2144), `shots/tasks-mobile.png` (390x2150).

## 1) Customer audit

### Database schema and relationships
- `customers` stores canonical profile fields: `public_id` (`cus_*`), name, phone/email/whatsapp, location/city/country/company, source (`source_type`, `source_name`, referrer fields), original source seller/review fields, `vehicle_interest`, `budget_min/max`, `status`, notes, `name_key`, `archived_at`, timestamps (`src/db/customers.ts`).
- Relationships: `customer_lead_links` links customers to preserved leads (`customers.links/linkedLeads/linkLead`); `customer_assignments` tracks current/historical employee ownership (`work.currentAssignment/assign/assignmentHistory`); `followup_tasks` references `customer_id` + `assigned_employee_id`; `activity_events` records customer changes. Contracts/loans/vehicle-request distributions/WhatsApp conversations also carry `customer_id` in their modules.
- No hard-delete path found. Archiving is soft (`status='archived'` + `archived_at`).

### Profile completeness
- Present: identity/contact, location, company, source, referrer, vehicle interest, budget range, notes, status, assignment.
- Missing for a full CRM profile: preferred contact channel, language, purchase timeline/intent stage, financing readiness, preferred models/body/fuel/price band structure, consent/opt-in, tags/segments, next action summary, last contact/last activity rollup, owner/manager-visible "health" indicators.

### Phone normalization and duplicate detection
- Lookup normalizes WhatsApp/phone variants (`whatsappPhoneVariants`) and compares compacted digits (`+ space - ( ) .` stripped) in `findByWhatsAppPhone` (`src/db/customers.ts`).
- Duplicate suggestion (`customers.candidates`) matches normalized `name_key` and/or exact compact phone variant; excludes current record; **includes archived customers** (good for re-add warning).
- Gaps: no E.164 canonical storage/validation; no fuzzy name/company matching, email matching, or cross-field scoring; duplicate check is advisory only (`POST /api/customers` returns `candidates` but still creates). UI shows "Review N possible duplicate(s)" status text only; no merge/review workflow.

### Source attribution
- Captured: `sourceType` (unknown/direct/website/whatsapp/walk_in/personal_referral/existing_customer/marketing/other), `sourceName`, referrer name/phone, original source seller employee id, source review status/approver/timestamp, showroom-help decision fields (`src/db/customers.ts`, `src/services/customer-types.ts`).
- Access control: non-admin responses redact source/referrer/original-seller/showroom-help decision fields (`redactCustomerForSession` in `src/routes/customers.ts`). Owner-only approval endpoint `PATCH /:id/owner-approval` enforces owner session.

### Assigned employee and ownership rules
- Current assignment = latest `customer_assignments` row with `ended_at IS NULL`. `work.assign` ends previous assignment and inserts a new one; logs activity.
- Access: non-admin customer list is filtered by `assignedEmployeeId`; get/update/status/archive check `employeeCanAccess` (current assignment). Task creation by non-admin requires current assignment to that customer.
- Auto-assignment: creating non-admin employee is auto-assigned on create. Admin can assign from Customer Office UI.
- Gaps: no transfer history UI; no manager/team ownership model; owner/admin can see all but no explicit "account owner" field separate from current assignee.

### Status / lifecycle
- Settable statuses: `prospect/active/inactive` (+ archived via archive action). Archive requires a reason and records activity; archived customers hidden by default.
- Gaps: lifecycle is coarse (no contacted/qualified/negotiating/won/lost/post-sale). "Won/lost reason" not captured on customer; contracts/loans exist but do not drive customer lifecycle.

### Activity and communication history
- `activity_events` logs create/update/archive/status/assignment and follow-up task changes.
- Customer detail API returns customer + linked leads + lead links (`GET /api/customers/:id`). WhatsApp conversation stores/uses `customerId` and phone; broker flow can create/link a customer.
- Gaps: no unified customer timeline UI (calls/WhatsApp/tasks/visits/test drives/loans/contracts). Customer Office is table-oriented; no profile drawer/page showing history, tasks, vehicles, loans, contracts, or communications.

### Vehicle interests, preferences, budget, financing needs, purchase intentions
- Structured: `vehicleInterest` (free text), `budgetMin/budgetMax` (validated min<=max), notes.
- Intent signals exist indirectly: task outcomes (`waiting_for_financing`, `waiting_for_vehicle_availability`, `customer_interested`, etc.), loan applications, vehicle requests, contracts.
- Gaps: no structured preferences (make/model/year/fuel/body), no financing-needed flag/stage, no purchase timeline/likelihood, no "waiting for vehicle" field on customer profile; signals are fragmented across modules.

### Segmentation and search/filter
- Backend list supports `search` (name/phone/email), `status`, `includeArchived`, and internal `assignedEmployeeId` scoping. No pagination.
- UI supports search + status filter + refresh; columns show name/publicId, phone, WhatsApp, status/source review/showroom-help, created date, assignment, actions.
- Gaps: no filters for source, assignee, city, budget, interest, last activity, stale/contact-due, or segment; no sort; no saved views; no pagination/infinite scroll (risk as data grows).

## 2) Customer journey audit

| Journey stage | Current support | Evidence / connection | Gap/risk |
|---|---|---|---|
| New inquiry | Partial | Leads module exists and remains separate; customer can be created manually; WhatsApp broker flow can create/link customer. | No consistent "new inquiry -> customer" flow for normal leads/WhatsApp conversations; lead linkage API exists in DB but UI/route flow is limited. |
| First contact | Partial | Follow-up tasks can be created; WhatsApp inbox exists. | No first-contact timestamp/SLA on customer; WhatsApp conversation linkage to customer is not a general documented workflow. |
| Qualification | Partial | Budget/interest/notes/status/source review fields. | No qualification checklist/stage, no budget-confirmed/financing-needed fields. |
| Vehicle recommendations | Weak | Vehicle interest text only. | No recommendation log, no linked suggested inventory items, no preference matching. |
| Showroom visits | Partial | Task category `showroom_visit`; showroom-help decision on customer. | No visit record entity/check-in/outcome; showroom help is approval metadata, not visit workflow. |
| Test drives | Weak/unknown linkage | Test-drives route/module exists in codebase. | No customer_id linkage evidenced in route grep; journey connection not auditable as connected. |
| Financing and loan applications | Partial | Loans route requires existing customer, stores amounts/bank/follow-up/assignment/status; logs activity. | Loan status does not update customer lifecycle/stage; no customer "financing waiting" rollup except task outcome. |
| Negotiation | Weak | Notes/tasks/outcomes only. | No negotiation stage, offer, or decision trail on customer. |
| Purchase and delivery | Partial | Contracts linked to customer/vehicle/loan; demo seed creates contract for a customer. | No end-to-end "deal won" workflow updating customer/task/loan/contract states together. |
| Lost opportunities | Weak | Customer status can be inactive; task outcome `customer_not_interested` exists. | No lost reason, reopen date, or win/loss reporting. |
| Future follow-up / returning customers | Partial | Follow-up Center + reminders + recurring next-follow-up from outcome/reschedule flows. | No "returning customer" detection, no long-term nurture cadence, no stale-customer queue. |

### Cross-module connection findings
- **Leads -> Customers:** schema supports links (`customer_lead_links`) and customer detail returns linked leads; leads route has no customer-linking behavior evidenced. Original inquiry preservation appears intended.
- **WhatsApp -> Customers:** WhatsApp stores `conversation.customerId` and has broker application customer creation/linking; general conversation-to-customer linking/creation path not evidenced.
- **Vehicle Requests -> Customers:** broker/distribution oriented (`broker_customer_id`); not a general customer vehicle-request journey.
- **Loans -> Customers:** directly linked (`customer_id`), customer must exist/not archived; source review status is read but not enforced beyond presence.
- **Contracts -> Customers:** directly linked (`customer_id`), can link loan and vehicle; customer must exist/not archived.
- **Sales/Test Drives -> Customers:** contracts represent sales/installment-sale records; test-drive linkage to customer not evidenced.
- **Duplicated/disconnected records risk:** customer can be created from multiple entry points (manual, WhatsApp broker flow) with advisory-only dedupe; leads/WhatsApp/requests may remain disconnected without explicit linking UI/workflow.

## 3) Follow-up audit

### Creation and linkage
- Tasks require `customerId`, title, due date; priority/category optional; assigned employee defaults to current user unless owner specifies (`src/routes/tasks.ts`). DB also enforces active/non-archived customer and active employee.
- Non-admin can create only for customers currently assigned to them. Good control.

### Scheduling, timezone, due/overdue
- Due datetime stored as ISO; API parses date input (`parseDate/parseOptionalDate`). UI treats input/display as Africa/Kigali (`TZ='Africa/Kigali'`, `toKigaliInputValue`, `fromKigaliInput`, `fmtDateTime` in `public/admin/followup-center.js`).
- Overdue = not completed/cancelled and `due_at < now` (ISO). Due soon reminder = due within next 15 minutes (and not older than 24h) and due reminder not sent.
- Gaps: no timezone field persisted per task; no business-hours/quiet-hours; no SLA/escalation policy; "due soon" window fixed.

### Reminders and notifications
- `runFollowUpReminders()` sends in-app notifications for due/overdue tasks (`src/services/followup-reminders.ts`), deduped by event key (`followup:{taskId}:{kind}:{bucket}`) and marked with sent timestamps.
- Recipients: assigned employee only. Permission gate: `tasks.read`. Owner gets ownerMessage in notification payload, but recipient list is only assignee.
- Scheduler: local `setInterval` every 5 minutes (`src/index.ts`, non-serverless) and cron endpoint exists (`/api/cron` mounted).
- Gaps: no escalation to manager/owner when ignored; no retry/backoff visibility; no email/SMS/push; no per-user reminder preferences; overdue reminder once/day by bucket may miss repeated nudges after long silence (by design, but limited).

### Assignment / reassignment / completion / outcome / reschedule / cancellation / history
- Assignment: required at create; reassignment owner-only (`PATCH /api/tasks/:id` rejects non-admin employee changes). Reassignment logs activity.
- Completion: status `completed` sets `completed_at`; UI "Complete" action also captures outcome/note and can create next follow-up.
- Outcome recording: outcome + outcomeNote supported; UI has Outcome modal and Complete modal; next follow-up can be scheduled.
- Reschedule: dueAt patch; UI reschedule modal (Kigali datetime) and optional description update.
- Cancellation: status `cancelled` sets `cancelled_at`; UI cancel modal records note as outcomeNote.
- History: `activity_events` logs status/field changes and reassignment detail; tasks retain status timestamps/reminder sent timestamps. No task-level audit timeline UI.

### Daily and weekly views; manager visibility
- Follow-up Center provides summary counters and tabs: Today, Overdue, Upcoming, In Progress, Waiting for Customer/Bank/Vehicle, Completed, Cancelled, All Open (`public/admin/index.html` / `followup-center.js`).
- Filters: search, employee (admin/manager only), priority, category.
- Gaps: no true calendar day/week planner, no workload by employee chart, no missed-follow-up aging report, no manager dashboard for "employees failing to follow up", no export. "All Open" tab name maps to client-side non-completed/non-cancelled filter (same as broad open view) which can confuse.

### Automatic vs manual creation
- Manual creation in Follow-up Center and legacy customer-office task form.
- Automatic creation: only "next follow-up" when user completes/records outcome and supplies next date (UI-driven). No automatic follow-up creation from new lead, WhatsApp message, missed call, loan stage change, contract event, or stale-customer rule.

## 4) CRM intelligence audit

### Available now
- Dashboard: today/overdue/upcoming follow-up lists and counts (`admin.js` uses `/api/tasks` and classifies).
- Follow-up Center: overdue/today/upcoming/in-progress/waiting/completed/cancelled/open totals.

### Missing / weak
- Customers needing attention today (beyond assigned task due date): no unified queue.
- Stale contacts / no-contact-since: not computed.
- Highly interested / likely to purchase soon: no scoring or stage model.
- Waiting for financing / waiting for vehicle: only task status/outcome fragments; no customer-level rollup.
- Opportunities at risk: no risk rules.
- Employees failing to follow up: no manager metric/report.
- Pipeline/conversion visibility: no funnel from inquiry -> qualified -> test drive -> financing -> contract -> won/lost.

## 5) UI/UX audit (desktop/mobile)

### Evidence
- Screenshots captured after owner login at `/admin` (local): `shots/customers-desktop.png`, `shots/customers-mobile.png`, `shots/tasks-desktop.png`, `shots/tasks-mobile.png`.
- Layout observations are based on DOM structure (`public/admin/index.html`) and JS rendering.

### Visual hierarchy & layout
- Follow-up Center has clearer operational hierarchy: summary cards, create form, tabs, filters, table. Good for daily work.
- Customers view mixes "Add customer" form, follow-up creation form, and directory table in one workspace; high information density and competing primary actions.

### Customer profile layout / navigation
- No dedicated customer profile page/drawer in the audited UI; directory is a table row with assign/archive/owner-review actions. "Open customer 360" hook exists (`window.openCustomer360`) but no visible row control in the table renderer.
- Navigation between customer details and activities requires context switching (Customers table, Follow-up Center, Loans/Contracts/WhatsApp/Leads separate views). High click cost.

### Follow-up scheduling experience
- Create form is straightforward (customer, assignee for admin, title, due datetime, priority, category, details). Kigali timezone is labeled in modal inputs.
- Common task click counts (approx): create follow-up = 5-7 fields/actions; complete+outcome+next step = open action menu area then Complete (2) + fill outcome/note/next date + Save (3-5); reschedule = Reschedule + pick datetime + Save (3).

### Search/filter/sort
- Customers: search + status filter only; no sort.
- Follow-ups: search + employee/priority/category filters + status tabs; no sort controls, no date range picker, no "my overdue" quick toggle beyond tabs.

### Status indicators, tables/cards/forms
- Status pills/badges used for task status/priority and customer status. Overdue row gets `fc-overdue` class and "Overdue" pill.
- Tables are dense on mobile; horizontal scroll/wrapping depends on global responsive CSS. Full-page mobile screenshots show long vertical pages.

### Empty/loading/error states
- Present: loading rows ("Loading customers�?�/Loading follow-ups..."), empty-state row text, inline error row/status messages (`error-text` / status spans).
- Gaps: no retry buttons, no skeletons, no partial-data warnings, no stale-data indicator.

### Accessibility/responsiveness
- Positives: labeled inputs/selects in many places, `aria-label` on search/filter/table regions, modal has `role="dialog"`/`aria-modal`.
- Gaps: owner review uses `prompt()` (poor accessibility/validation), action buttons in dense tables are small/repetitive, no keyboard focus trap management shown for modal, color-only status cues risk, mobile table interaction likely cramped.

## 6) Priority findings (actionable)

### Critical / high
1. **No unified customer journey/timeline.** Customer profile lacks a detail view linking leads, WhatsApp, tasks, visits/test drives, loans, contracts, and activity history.
2. **Duplicate prevention is advisory only.** Creation is not blocked/reviewed; no merge workflow; phone normalization is not canonical E.164.
3. **CRM intelligence is minimal.** No stale-contact, risk, financing-waiting, purchase-likelihood, or employee-follow-up performance views.
4. **Follow-up automation/escalation gaps.** Reminders go only to assignee (in-app), no manager/owner escalation, no automatic follow-ups from key events.

### Medium
5. **Customer segmentation/filtering is too thin.** Search/status only; no source/assignee/city/budget/interest/stale filters, no sort/pagination.
6. **Lifecycle model is coarse.** Prospect/active/inactive/archived cannot represent sales pipeline stages or lost reasons.
7. **UI density and click cost.** Customer Office combines multiple forms; owner review uses prompts; no profile drawer; mobile tables are dense.
8. **Connection gaps across modules.** Test-drive/lead/WhatsApp/vehicle-request linkage to customer is partial or not consistently surfaced.

### Low
9. **Terminology/UX polish.** "All Open" tab behavior can confuse; some loading strings contain mojibake (`Loading�?�`) in source.
10. **No weekly planner/workload view.** Follow-up Center is list/tab based, not calendar/workload oriented.

## 7) Audit pass (requested scenarios)

- Customer audit: **Partial pass** (core schema/assignment/archive/redaction exist; gaps in dedupe, profile depth, segmentation, timeline).
- Customer journey: **Fail/partial** (key modules exist but not connected into one auditable end-to-end journey).
- Follow-up audit: **Partial pass** (solid core task lifecycle/reminders/Kigali UI; gaps in escalation, calendar/workload, automation).
- CRM intelligence: **Fail** (only basic due/overdue/today counts).
- UI/UX audit: **Partial pass** (usable Follow-up Center; customer workspace dense and lacks profile-centric workflow).

## 8) Safe verification notes
- No DB writes/migrations were run. No Meta/WhatsApp sends, no PIN submissions, no recovery actions.
- Screenshots were taken from local admin UI after login; evidence references file paths/dimensions only, no PII extracted.
