# Feature Specification: Shop Onboarding

**Feature Branch**: `002-shop-onboarding`

**Created**: 2026-07-16

**Status**: Draft

**Input**: User description: "flow gian hàng (shop)" — BUYER applies to open a shop; Admin approves/rejects pending applications and handles shop violations. Sources: `flow-01-shop-apply.png`, `flow-02-shop-admin.png`.

**Depends on**: `001-user-account` (BUYER accounts, Admin/SuperAdmin operators, authentication/RBAC).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - BUYER submits a shop application (Priority: P1)

A signed-in BUYER opens the “Open Shop” form, enters shop name, tax ID, and supporting document image, confirms tax ID accuracy (UI reminder), and submits. After role and uniqueness checks, the application is saved as PENDING and Admins are notified.

**Why this priority**: Without applications, the approval lifecycle cannot start; this is the seller onboarding entry point.

**Independent Test**: As BUYER with no shop, submit a valid unique application; confirm PENDING status and Admin notification. Retry with duplicate name / duplicate tax-in-country / existing PENDING or APPROVED shop and confirm errors.

**Acceptance Scenarios**:

1. **Given** a signed-in BUYER with no shop (or only a REJECTED shop), **When** they submit a unique shop name, unique tax ID for their country, and a document image, **Then** the application is saved/updated with status PENDING, Admins are notified of a new application, and the BUYER receives create-success feedback.
2. **Given** a visitor who is not an authenticated BUYER, **When** they attempt to submit a shop application, **Then** the system refuses the action.
3. **Given** the BUYER already has a shop in PENDING or APPROVED status, **When** they submit another application, **Then** they see an error that only one shop is allowed.
4. **Given** the BUYER’s previous shop is REJECTED, **When** they submit again with valid unique data, **Then** resubmission is allowed (save/update to PENDING).
5. **Given** a shop name already used by another shop, **When** they submit, **Then** they see “shop name already exists” and nothing is created/updated to PENDING for that attempt.
6. **Given** a tax ID already used by another shop in the same country, **When** they submit, **Then** they see an error that the tax ID is duplicated in that country and must be checked again.
7. **Given** the Open Shop form, **When** the BUYER views it before submit, **Then** they see a clear reminder to carefully verify tax ID accuracy themselves.

---

### User Story 2 - Admin approves or rejects a PENDING shop (Priority: P1)

An Admin reviews a PENDING shop application. Continuous reminders remain until the ticket is handled. On reject, a reason (required, max 150 characters, any language) is stored and status becomes REJECTED. On approve, shop becomes APPROVED and the owner gains SELLER while keeping BUYER (BUYER + SELLER) in one atomic outcome. The user is notified of the result.

**Why this priority**: Constitution approval lifecycle for Shop; unlocks selling.

**Independent Test**: Approve PENDING → APPROVED + owner has BUYER and SELLER; Reject PENDING with reason → REJECTED; Reject without reason blocked; user notified in both cases.

**Acceptance Scenarios**:

1. **Given** a PENDING shop application, **When** an authorized Admin approves it, **Then** shop status becomes APPROVED, the owner has roles BUYER and SELLER, both status and role changes succeed together (no half-applied approve), and the owner is notified of the result.
2. **Given** a PENDING shop application, **When** an authorized Admin rejects it with a mandatory reason ≤ 150 characters, **Then** shop status becomes REJECTED, the reason is stored, and the owner is notified.
3. **Given** a PENDING shop application, **When** an Admin tries to reject without a reason, **Then** rejection is not applied.
4. **Given** pending applications awaiting review, **When** they remain unprocessed, **Then** Admins continue to receive reminders until each ticket is approved or rejected.
5. **Given** a caller without Admin shop-review permission, **When** they attempt approve/reject, **Then** the system refuses the action.

---

### User Story 3 - Admin handles an APPROVED shop violation (Priority: P2)

An Admin locks an active (APPROVED) shop for policy violation by setting status to REJECTED. The owner’s experience directs them to contact Admin. Continuous Admin notifications for the case are activated. The owner is notified of the handling result.

**Why this priority**: Trust & safety after shops are live; depends on approved shops from Story 2.

**Independent Test**: As Admin, mark an APPROVED shop as violation → status REJECTED; owner sees contact-Admin guidance; Admin notification active; owner notified.

**Acceptance Scenarios**:

1. **Given** an APPROVED shop, **When** an authorized Admin applies a violation lock, **Then** shop status becomes REJECTED and the owner is notified of the result.
2. **Given** a shop just marked for violation, **When** the owner views shop/seller experience, **Then** they are directed to contact Admin.
3. **Given** a violation case, **When** it is opened, **Then** continuous Admin notifications for that case are active until resolved per operations practice.
4. **Given** an unauthorized caller, **When** they attempt violation handling, **Then** the system refuses the action.

---

### Edge Cases

- Tax ID format: empty, non-digit, longer than the allowed maximum digit length
- Missing or unsupported document image upload
- Concurrent two applications from same BUYER (only one PENDING/APPROVED shop may result)
- Concurrent approve and reject on the same PENDING shop (one decisive outcome; the other fails safely)
- Approve when owner account no longer exists or is LOCKED
- Resubmit after REJECTED with same shop name/tax ID that another shop now holds — must fail uniqueness checks
- Tax ID unique in country A but same digits in country B — allowed
- Rejection reason exactly 150 characters (allowed); 151 (rejected)
- Violation on a shop that is already PENDING or already REJECTED — reject or no-op with clear error (default: only APPROVED shops can enter violation path)

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Authenticated users with role BUYER MUST be able to open the shop application form and submit shop name, tax ID, and document image.
- **FR-002**: The application form MUST show a reminder that the applicant is responsible for verifying tax ID accuracy.
- **FR-003**: Tax ID MUST accept at most 15 digits (per apply flow `flow-01-shop-apply.png`); invalid length/format MUST be rejected.
- **FR-004**: System MUST verify BUYER role before accepting an application.
- **FR-005**: System MUST allow at most one shop per user in PENDING or APPROVED status (“only one shop allowed”).
- **FR-006**: System MUST allow resubmission when the user’s existing shop status is REJECTED (save/update back to PENDING after validations).
- **FR-007**: System MUST reject applications when the shop name already exists.
- **FR-008**: System MUST reject applications when the tax ID already exists for another shop in the same country, with a message naming that country.
- **FR-009**: Successful submission MUST persist the shop application with status PENDING and notify Admin accounts that a new application exists.
- **FR-010**: Admins MUST be able to view PENDING application details and choose Approve or Reject.
- **FR-011**: Pending-application tickets MUST keep notifying Admins until processed (approved or rejected).
- **FR-012**: Reject MUST require a reason, maximum 150 characters, supporting all languages; without a valid reason, status MUST NOT change.
- **FR-013**: Reject MUST set shop status to REJECTED and store the reason.
- **FR-014**: Approve MUST set shop status to APPROVED and grant the owner role SELLER while retaining BUYER (BUYER + SELLER) as one atomic business outcome.
- **FR-015**: After approve, reject, or violation handling, System MUST notify the shop owner of the result.
- **FR-016**: Authorized Admins MUST be able to mark an APPROVED shop as violation-locked by setting status to REJECTED.
- **FR-017**: After a violation lock, the owner-facing experience MUST instruct them to contact Admin.
- **FR-018**: Violation cases MUST activate continuous Admin notifications for that case.
- **FR-019**: Approve, reject, and violation actions MUST require Admin (or equivalent) authentication and authorization.
- **FR-020**: Shop status transitions and role grants for this feature MUST be auditable (who, what, when, outcome, rejection reason when applicable).

### Constitution Constraints

- **Business flow**: Apply → PENDING + Admin notify; Admin approve (APPROVED + SELLER) / reject (REJECTED + reason); violation → REJECTED + contact Admin. Diagrams: `flow-01-shop-apply.png`, `flow-02-shop-admin.png`.
- **Authn/Authz**: BUYER required to apply; Admin permission required to approve/reject/violation-handle.
- **Transactions**: Approve MUST apply shop APPROVED and SELLER grant together with no partial success.
- **Approval lifecycle**: Shop MUST use PENDING → APPROVED | REJECTED; violation moves APPROVED → REJECTED.
- **Audit**: Approvals, rejections (with reason), and violation locks MUST be audited.
- **API conventions**: Validation errors for format/uniqueness; create success on new PENDING application; consistent admin action results.

### Key Entities

- **Shop**: Owned by one user; fields include name, tax ID, country (for tax uniqueness), document evidence; status PENDING | APPROVED | REJECTED; optional rejection reason.
- **Shop application / dossier**: The submission package (name, tax ID, document) under review when PENDING.
- **User roles**: BUYER (applicant); after approve, BUYER + SELLER; Admin processes tickets.
- **Admin review ticket**: Pending or violation case that drives continuous Admin notifications until handled.
- **Audit record**: Approve / reject / violation actions with actor, target shop, outcome, reason.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A BUYER can submit a complete shop application in under 5 minutes when documents are ready.
- **SC-002**: 100% of successful submissions result in PENDING status and an Admin new-application notification.
- **SC-003**: Users with an existing PENDING or APPROVED shop are blocked from creating another in 100% of tested cases.
- **SC-004**: REJECTED owners can resubmit; after valid resubmit, status is PENDING again in 100% of tested cases.
- **SC-005**: Duplicate shop name or same-country tax ID never creates/updates a PENDING application in 100% of tested cases.
- **SC-006**: Approve never leaves APPROVED without SELLER, or SELLER without APPROVED, in 100% of tested cases.
- **SC-007**: Reject without a reason never changes status in 100% of tested cases; reasons over 150 characters are rejected.
- **SC-008**: After violation lock, shop is REJECTED and owner is guided to contact Admin in 100% of tested cases.
- **SC-009**: 100% of approve/reject/violation outcomes produce an owner notification attempt.
- **SC-010**: Unprocessed PENDING tickets continue to surface to Admins until cleared (verified in an ops/usability check).

## Assumptions

- Approved diagrams `flow-01-shop-apply.png` and `flow-02-shop-admin.png` are the business source of truth for this feature.
- Feature `001-user-account` provides BUYER registration/sign-in and Admin operators.
- Tax ID maximum length is **15 digits** as on the apply flow; non-digit characters are invalid.
- Country used for tax uniqueness is part of the shop application context (selected on the form or taken from the applicant’s profile country). Same tax ID in a different country is allowed.
- “Only one shop” means one shop record per user lifecycle; REJECTED may be updated in place on resubmit rather than creating a second row.
- Continuous Admin notifications means persistent reminders until the ticket is processed (channel/transport is a planning concern).
- Violation path applies only to APPROVED shops; setting status to REJECTED blocks selling for that shop. SELLER role is not automatically removed on violation unless a later feature defines role revocation (owner must contact Admin to remediate).
- Document image upload supports common image types sufficient for tax/business evidence; virus scanning and storage provider are planning concerns.
- SuperAdmin may perform the same Admin shop actions when granted the same permissions.
- Payout, product listing, and inventory flows are out of scope for this feature.
