# Feature Specification: User Account

**Feature Branch**: `001-user-account`

**Created**: 2026-07-16

**Status**: Draft

**Input**: Clarified business flows for user account (replacing the earlier blurry composite). Sources:
- `flow-01-registration.png` — customer registration
- `flow-02-admin-account.png` — Admin/SuperAdmin lock / unlock / delete
- `flow-03-profile.png` — profile update and password change

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Customer registers with OTP and becomes a BUYER (Priority: P1)

A visitor opens the registration form, enters email and password, passes format and uniqueness checks, verifies an OTP sent to that email, receives a BUYER role, is signed in automatically, and is redirected to Home.

**Why this priority**: Entry point for all customer journeys; no shopping without an account.

**Independent Test**: Register with a new email, enter correct OTP, confirm BUYER role, signed-in Home access, and that no account exists until OTP succeeds.

**Acceptance Scenarios**:

1. **Given** a visitor on the registration form with a valid unused email and password, **When** they complete OTP verification successfully, **Then** a new account is saved, role BUYER is assigned, they receive a login session, see registration success, and are redirected to Home already signed in.
2. **Given** an invalid email format, **When** they submit registration, **Then** they see a format error and no OTP is sent and no account is created.
3. **Given** an email already used by an existing account, **When** they submit registration, **Then** they are told the email is already in use (conflict) and no new account is created.
4. **Given** OTP was sent, **When** they enter an incorrect OTP, **Then** they see an OTP error and the account is not created.
5. **Given** registration has not completed OTP, **When** the visitor abandons the flow, **Then** no customer account exists for that email.

---

### User Story 2 - Returning customer signs in (Priority: P1)

An ACTIVE customer with role BUYER signs in with email and password to use the app again.

**Why this priority**: Registration only covers first-time entry; returning users and profile management require sign-in. Not drawn as its own box on the registration sheet, but required by profile and post-registration session behavior.

**Independent Test**: Sign in as ACTIVE BUYER; deny LOCKED and deleted accounts.

**Acceptance Scenarios**:

1. **Given** an ACTIVE account with correct email and password, **When** the customer signs in, **Then** they receive an authenticated session and can access customer areas.
2. **Given** wrong credentials, **When** they attempt sign-in, **Then** access is denied with a generic authentication failure message.
3. **Given** a LOCKED account, **When** they attempt sign-in, **Then** access is denied because the account is locked.
4. **Given** an account that was soft-deleted by an admin, **When** someone tries those credentials, **Then** sign-in fails (account treated as unavailable / deleted).

---

### User Story 3 - Admin locks, unlocks, or permanently deletes a customer (Priority: P2)

An Admin or SuperAdmin, after successful authentication and authorization, chooses LOCK, UNLOCK, or DELETE on a customer account. Email notification is queued in the background so the admin action can finish without waiting for email delivery. On LOCK, any existing login session for that customer is force-invalidated.

**Why this priority**: Operations and trust & safety controls; depends on registered customers from P1.

**Independent Test**: As authorized Admin: LOCK (status + immediate session kill + email queued); UNLOCK (ACTIVE + email queued); DELETE (soft DELETED + session kill + email queued + email reusable); unauthorized caller rejected.

**Acceptance Scenarios**:

1. **Given** an Admin/SuperAdmin with a valid session, **When** they choose LOCK on a customer, **Then** account status becomes LOCKED, existing sessions for that customer are invalidated immediately (force logout), an email job “account locked” is queued, and the admin receives operation success.
2. **Given** a LOCKED customer, **When** an authorized Admin chooses UNLOCK, **Then** status becomes ACTIVE, an “account unlocked” email job is queued, and the admin receives operation success.
3. **Given** a customer account, **When** an authorized Admin chooses DELETE, **Then** the account is soft-deleted (`status = DELETED`), sessions are invalidated, the email is freed for re-registration, a “account deleted” email job is queued, and the admin receives operation success. The user row is retained for foreign-key / audit integrity.
4. **Given** any caller without a valid authenticated admin session or without permission, **When** they attempt lock/unlock/delete, **Then** the system refuses the action (unauthorized / forbidden).
5. **Given** email delivery is slow or temporarily failing, **When** the admin action succeeds, **Then** the admin still receives success without waiting for the email to be sent; the notification is processed asynchronously.

---

### User Story 4 - Customer updates profile or changes password (Priority: P2)

A signed-in customer opens “My Profile” and either updates profile fields (photo, full name, email, …) or changes password. Email change requires OTP on the new email. Password change requires verifying the current password. On success, the UI shows success and refreshes displayed data.

**Why this priority**: Self-service account maintenance after registration/sign-in.

**Independent Test**: Update name only; change email with OTP; fail wrong OTP; change password with correct/incorrect current password; unauthenticated access denied.

**Acceptance Scenarios**:

1. **Given** a signed-in customer updating profile fields without changing email, **When** data validates, **Then** data is saved, they see “update successful”, and profile data is refreshed on screen.
2. **Given** invalid profile field formats, **When** they submit, **Then** they see a format error and nothing is saved.
3. **Given** a signed-in customer changing email, **When** they verify the OTP sent to the new email, **Then** the email is updated, they see success, and data is refreshed.
4. **Given** a signed-in customer changing email, **When** OTP is wrong, **Then** they see an OTP error and the email is not changed.
5. **Given** a signed-in customer changing password, **When** the current password is correct, **Then** the new password is stored securely, they see success, and data is refreshed.
6. **Given** a signed-in customer changing password, **When** the current password is wrong, **Then** they see “incorrect old password” and the password is not changed.
7. **Given** an unauthenticated visitor, **When** they attempt profile or password changes, **Then** access is denied.

---

### User Story 5 - Forgot password via email OTP (Priority: P2)

A visitor who cannot sign in opens forgot-password, submits their email, receives an OTP, enters the OTP with a new password, and can sign in with the new password. Existing sessions are invalidated after reset.

**Why this priority**: Completes credential recovery previously out of scope; pairs with sign-in (US2).

**Independent Test**: Request OTP for known ACTIVE email → reset with correct OTP → sign-in with new password; wrong OTP fails; unknown email still returns generic success (no account leak); LOCKED/DELETED do not receive usable reset.

**Acceptance Scenarios**:

1. **Given** an ACTIVE account email, **When** the visitor requests a reset OTP, **Then** an OTP email job is queued and the API returns a generic success message.
2. **Given** a valid OTP for that email, **When** they submit OTP + new password (≥8 chars), **Then** the password is updated, sessions are invalidated, and they can sign in with the new password.
3. **Given** a wrong or expired OTP, **When** they attempt reset, **Then** they see an OTP error and the password is unchanged.
4. **Given** an email with no account (or non-resettable status), **When** they request OTP, **Then** the API still returns the same generic success (no enumeration).

---

### Edge Cases

- OTP expired, already used, or rate-limited (too many sends/attempts) for registration, email change, or password reset
- Registration abandoned after OTP sent — no account until OTP succeeds
- Concurrent admin actions on the same account (define last-write / reject-if-missing after delete)
- After soft DELETE, the same email MAY register again as a new account (tombstone email frees uniqueness)
- LOCKED user with an existing session: session is invalidated immediately; protected actions fail until a new successful sign-in after UNLOCK
- UNLOCK does not automatically restore old sessions; customer must sign in again if previously force-logged-out
- Profile update when new email is already used by another account — reject
- Password change when new password equals old password — allowed if current password verifies and policy is met (see Assumptions)
- Forgot-password request for LOCKED or DELETED accounts MUST NOT send a usable OTP (treat like unknown email for response; no mail or no challenge)

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Visitors MUST be able to open a registration form and submit email + password.
- **FR-002**: System MUST validate email format before uniqueness check or OTP send.
- **FR-003**: System MUST reject registration with a conflict when the email already exists.
- **FR-004**: System MUST send an email OTP and MUST create the account only after OTP verification succeeds.
- **FR-005**: System MUST store passwords only in non-reversible hashed form (never plaintext).
- **FR-006**: On successful registration OTP, System MUST assign role **BUYER** automatically.
- **FR-007**: On successful registration, System MUST persist the new account, issue a login session, return registration success, and redirect the customer to Home already signed in.
- **FR-008**: System MUST allow ACTIVE customers to sign in with email and password.
- **FR-009**: System MUST deny sign-in for LOCKED and DELETED accounts.
- **FR-010**: Admin and SuperAdmin MUST be authenticated and authorized before LOCK, UNLOCK, or DELETE.
- **FR-011**: LOCK MUST set account status to LOCKED and MUST immediately invalidate that customer’s existing login sessions (force logout).
- **FR-012**: UNLOCK MUST set account status to ACTIVE (MUST reject UNLOCK when status is DELETED).
- **FR-013**: DELETE MUST soft-delete the account (`status = DELETED`), invalidate sessions, free the original email for re-registration, and retain the user row for referential integrity (no physical DELETE of the Users row).
- **FR-014**: After LOCK, UNLOCK, or DELETE preparation, System MUST queue an email notification job asynchronously (admin success MUST NOT wait on email send).
- **FR-015**: LOCK email content MUST indicate the account was locked; UNLOCK unlocked; DELETE deleted.
- **FR-016**: Successful admin LOCK/UNLOCK/DELETE MUST return operation success to the admin.
- **FR-017**: Signed-in customers MUST be able to update profile fields (at least photo, full name, email) with validation.
- **FR-018**: Changing email MUST send OTP to the new email and MUST persist the change only after OTP succeeds.
- **FR-019**: Password change MUST verify the current password before storing the new hashed password.
- **FR-019a**: System MUST support forgot-password: send email OTP and set a new password only after OTP succeeds.
- **FR-019b**: After successful password reset, System MUST invalidate existing sessions (bump session / revoke refresh).
- **FR-020**: Successful profile or password updates MUST show success and refresh the displayed data.
- **FR-021**: Profile and password change endpoints MUST require authentication; forgot-password request/reset endpoints are public.
- **FR-022**: Sensitive account controls (lock/unlock/delete) and credential/profile security-relevant changes MUST be auditable (who, what, when, outcome).

### Constitution Constraints

- **Business flow**: Follow the clarified diagrams — registration OTP → BUYER → auto sign-in; admin LOCK / UNLOCK / soft DELETE + async email; profile update with email OTP / password change with old-password check; **forgot-password OTP reset** (added 2026-07). Sources: `flow-01-registration.png`, `flow-02-admin-account.png`, `flow-03-profile.png` (+ forgot-password API under Auth).
- **Authn/Authz**: Public: register, OTP, sign-in, forgot-password. Protected: profile, password change. Admin actions: authenticated Admin/SuperAdmin with permission.
- **Transactions**: Account creation (user + credentials + BUYER role) MUST be atomic; admin status/delete mutations MUST leave consistent account state before success is returned.
- **Approval lifecycle**: N/A (customer account statuses ACTIVE/LOCKED/deleted; not shop/product approval).
- **Audit**: Admin lock/unlock/delete and sensitive profile/password changes MUST be auditable.
- **API conventions**: Clear validation errors; conflict on duplicate email; success on create/update/admin ops; admin response not blocked by email delivery.
- **Soft delete**: Admin DELETE sets `status = DELETED`, frees email for re-registration, retains the user row (Constitution soft-delete default).

### Key Entities

- **User**: Customer account; status ACTIVE | LOCKED | DELETED; profile attributes.
- **Role assignment**: BUYER assigned at registration; Admin/SuperAdmin for operators.
- **Credential**: Email/password authentication material (hashed secret).
- **OTP Challenge**: Short-lived code for registration, email-change, or password-reset verification.
- **Session**: Authenticated access; can be force-invalidated on LOCK.
- **Email notification job**: Background work to notify customers after admin actions.
- **Audit record**: Who performed lock/unlock/delete or sensitive self-service changes, when, outcome.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A new customer can complete registration (including OTP) and reach Home signed in under 3 minutes on a normal connection.
- **SC-002**: 100% of successful registrations result in role BUYER and an authenticated Home session without a second manual sign-in.
- **SC-003**: Duplicate-email registration is rejected before account creation in 100% of tested cases.
- **SC-004**: Incorrect OTP never creates an account in 100% of tested cases.
- **SC-005**: After LOCK, the customer’s existing session stops working for protected actions within 30 seconds, and new sign-in is denied while LOCKED.
- **SC-006**: After DELETE, the account cannot sign in and the email can be used to register a new account.
- **SC-007**: Admin receives operation success for LOCK/UNLOCK/DELETE without waiting for email delivery; 100% of those actions enqueue a notification job.
- **SC-008**: Email change without successful OTP never persists the new email in 100% of tested cases.
- **SC-009**: Password change with wrong current password never updates the password in 100% of tested cases.
- **SC-010**: At least 95% of users in usability checks can complete register or sign-in without assistance when following on-screen guidance.

## Assumptions

- The three clarified flow images in this feature folder are the approved business flows (Constitution: Business Flow First). The earlier blurry composite is obsolete.
- “Cấp Token đăng nhập” means the customer receives an authenticated session after registration; the same session model applies to sign-in.
- Standalone email/password sign-in is in scope (required for returning users and profile) even though it is not a separate diagram sheet.
- Admin and SuperAdmin both may LOCK / UNLOCK / DELETE when authorized; finer permission splits can be added later.
- Soft DELETE for admin account removal (status DELETED) supersedes earlier physical-delete interpretation of `flow-02-admin-account.png` (product decision 2026-07).
- Force logout on LOCK means existing sessions for that user become invalid immediately (implementation of the blacklist/store is a planning concern).
- Admin notification emails are asynchronous via a background queue so API/admin UX is not blocked.
- OTP is email-only; SMS OTP out of scope.
- OTP validity defaults to 10 minutes; resend allowed with rate limiting.
- Password policy default: minimum 8 characters.
- Changing password to the same value as current is allowed if current password verifies and policy is met.
- Forgot-password via email OTP is in scope (FR-019a/b). Social login and MFA beyond email OTP remain out of scope.
- Seller/shop staff onboarding is out of scope; this feature covers BUYER customers plus Admin/SuperAdmin management of those customers.
