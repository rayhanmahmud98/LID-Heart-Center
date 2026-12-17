# Security Summary

**Reviewed Files**: 57
**Issues Resolved**: 15

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Browser Session Persistence & Token Isolation | `src/server/middleware/auth.ts`, `src/server/routes/auth.ts`, `src/lib/api.ts`, `src/context/AuthContext.tsx` | 60, 128, 1, 70 | Authentication tokens were returned in login JSON and held in client JavaScript memory, causing full page reloads to lose the session. | High | Fixed | Login, demo sign-in, and owner claim now issue server-managed `HttpOnly` session cookies (`lid_session`) with `SameSite=Lax` over HTTP localhost and `SameSite=None; Secure; Partitioned` over HTTPS iframes, remove raw tokens from JSON responses, and restore sessions cleanly on reload via `GET /api/auth/me` with zero `localStorage`/`sessionStorage` usage. |
| Cross-Site Request Forgery (CSRF) Controls | `src/server/crypto.ts`, `src/server/middleware/auth.ts`, `src/server/app.ts` | 32, 117, 37 | Cookie-based sessions without CSRF protection would allow cross-site state-changing requests. | High | Fixed | Added `csrfProtect` middleware enforcing `Origin`/`Host` matching on all API mutations plus timing-safe verification of a session-bound HMAC `X-CSRF-Token` and `X-Requested-With: XMLHttpRequest` on cookie-authenticated mutations, logging `ACCESS_DENIED` on failure. |
| Least-Privilege Financial & Audit Scoping | `src/server/routes/dashboard.ts`, `src/server/routes/patients.ts`, `src/pages/DashboardPage.tsx`, `src/pages/PatientProfilePage.tsx` | 15, 44, 150, 250 | Clinical roles (`DOCTOR`, `EECP_OPERATOR`) holding `dashboard.view` or `patients.view` without financial or audit permissions could still receive financial totals or audit history in API responses. | Medium | Fixed | Scoped Dashboard KPIs/charts/widgets and Patient 360° directory/profile responses strictly by `payments.view`, `expenses.view`, `seminars.view`, and `audit.view`, and updated UI pages to hide unpermitted financial/audit sections cleanly. |
| Session Timeout Enforcement | `src/server/routes/auth.ts` | 114, 207, 271 | Login, demo login, and first-run admin claim previously ignored `settings.sessionTimeoutMinutes` and hardcoded 8 hours. | Medium | Fixed | Session expiration and cookie `Max-Age` both read `settings.sessionTimeoutMinutes` inside the transaction before creating the hashed session record. |
| Refund Balance & Verification Controls | `src/server/routes/payments.ts` | 555, 579, 669 | Refund requests lacked a server-side ceiling against verified collections, did not verify linked `paymentId` ownership/status, and lacked a rejection endpoint. | High | Fixed | Enforced `verifiedPaidPaisa - committedRefundsPaisa` ceiling, verified linked `paymentId` belongs to the patient service/treatment and is `Verified`, and added `POST /api/payments/refunds/:id/reject` with mandatory reason and audit trail. |
| Concurrent Appointment Race Condition | `src/server/store/postgresStore.ts` | 2438 | Concurrent booking requests on the same date could inspect overlapping slots simultaneously before committing. | High | Fixed | Added per-date PostgreSQL transaction advisory locking (`pg_advisory_xact_lock`) and `FOR UPDATE` row locks on single-record finders. |
| Clinical Update & PG SQL Parity Fixes | `src/server/routes/dietCards.ts`, `eecp.ts`, `seminars.ts`, `postgresStore.ts` | 681, 473, 395, 2117 | `DietDailyLog` date edits, missing EECP asset ID validation, seminar doctor catalog linkage, and 3 PostgreSQL `UPDATE` column omissions (`protocol_version`, `start_date`, `log_date`) were incomplete. | Medium | Fixed | Persisted `logDate` on diet log `PATCH`, rejected nonexistent machine/operator/doctor IDs on EECP session updates, resolved Doctor catalog IDs on seminar conversion, added missing SQL `UPDATE` columns, and pruned backup metadata queries to omit `snapshot_data`. |
| Staff Salary Access & Mutation Guard | `src/server/routes/users.ts` | 55, 132, 144 | Needed consistent guarantee that staff without salary permission cannot read or overwrite `salaryPaisa` during profile updates. | Medium | Fixed | Enforced `hasPermission(actor, 'staff.view_salary')` on both `GET /api/admin/staff` (stripping `salaryPaisa`) and `PATCH /api/admin/staff/:id` (retaining existing salary unless authorized). |
| Clinical Asset & Discontinued Treatment Guards | `src/server/routes/eecp.ts` | 233, 249, 382 | Sessions could potentially be logged against `Discontinued` packages or `Maintenance` machines, or with invalid time ordering (`endTime <= startTime`). | Medium | Fixed | Blocked session creation on `Discontinued` packages and `Maintenance` machines (in both EECP and Appointment updates) and validated `endTime > startTime`. |
| Unbounded Audit Export & Missing Snapshot Restore | `src/server/store/memoryStore.ts`, `postgresStore.ts` | 735, 3391 | `exportBackupSnapshot()` truncated audit logs to 500 entries and PostgreSQL `restoreBackupSnapshot()` needed transactional upcasting parity. | High | Fixed | Removed audit truncation, added canonical key-sorted SHA-256 verification (`computeSha256`), and implemented transactional PostgreSQL restore with advisory locking while preserving append-only `audit_logs` and Main Admin protection. |
| Production Bootstrap & Password Isolation | `src/server/seed/demoData.ts`, `postgresStore.ts` | 78, 1533 | `MAIN_ADMIN_INITIAL_PASSWORD` was applied to all demo users, and fresh databases seeded demo patients/financial records even when `ERP_ENV_MODE=production`. | High | Fixed | Restricted `MAIN_ADMIN_INITIAL_PASSWORD` strictly to `usr-main-1`, added clean `buildProductionDataset()` with zero demo clinical/financial rows, and enforced `ERP_ENV_MODE=production` at repository level. |
| Settings Backup Metadata Scoping | `src/server/routes/settings.ts` | 74 | `GET /api/settings` returned backup records to any authenticated user without checking `backup.manage`. | Low | Fixed | Filtered `backups` in `GET /api/settings` so only users with `backup.manage` receive backup history. |
| PostgreSQL Cold-Start Race & Schema Parity | `src/db/schema.ts`, `0001_initial_schema.sql`, `0002_service_expansion.sql` | 45, 404 | Cold-start schema/seed initialization lacked an advisory lock, migrations lacked matching indexes, and `users` lacked `uq_single_main_admin`. | Medium | Fixed | Added `initPromise` + `pg_advisory_lock` in `ensureInitialized()` and synchronized all 27 tables and indexes 1:1 across Drizzle schema and SQL migrations `0001` + `0002`. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Password & Session Token Hashing | `src/server/crypto.ts` | Passwords use random 16-byte salts with `crypto.scryptSync` and timing-safe comparison (`crypto.timingSafeEqual`). Session tokens use 32-byte CSPRNG tokens stored only as HMAC-SHA256 hashes in the database and delivered to browsers in `HttpOnly` cookies. |
| Cookie Session Lifecycle & CSRF | `src/server/middleware/auth.ts` | `requireAuth` validates active, non-revoked, non-expired `HttpOnly` session cookies and clears invalid cookies immediately; logout, password change, and user deactivation revoke server sessions immediately; `csrfProtect` checks `Origin` + session-bound `X-CSRF-Token` + `X-Requested-With`. |
| Authentication & Role Permissions | `src/server/middleware/auth.ts` | Every protected API route requires `requireAuth` and explicit `requirePermission`/`requireSuperAdmin` (4 canonical roles: `SUPER_ADMIN`, `ADMIN`, `MANAGER`, `EMPLOYEE`), logging `ACCESS_DENIED` on failure. |
| Super Admin Ownership Protection | `src/shared/rbac.ts`, `0001_initial_schema.sql` | `assertUserModificationAllowed` blocks non-Super-Admin modification, suspension, deactivation, demotion, permission stripping, or deletion of `SUPER_ADMIN` or the last active `SUPER_ADMIN`, backed by PostgreSQL trigger `trg_protect_main_admin` and partial unique index `uq_single_main_admin`. |
| SQL Injection Prevention | `src/server/store/postgresStore.ts` | All PostgreSQL queries use `$1, $2, ...` parameterized bindings via `pg` (`node-postgres`); zero dynamic SQL string interpolation of user input. |
| Bank & MFS Account Masking | `src/server/crypto.ts` | Full account numbers are masked via `maskAccountNumber` on the server so only masked strings and last-4 digits are persisted and displayed. |
| Append-Only Audit Trail | `src/db/migrations/0001_initial_schema.sql` | PostgreSQL trigger `trg_audit_logs_immutable` blocks `UPDATE` and `DELETE` on `audit_logs`; no destructive edit/delete endpoints exist for audit logs or verified financial records. |
| Rate Limiting & Security Headers | `src/server/app.ts` | `/api/auth` routes enforce IP rate limiting (`60` requests/min via `express-rate-limit`), and responses set `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Permissions-Policy`. |
| Dependency Audit (`npm audit`) | `package.json`, `package-lock.json` | Runtime Express/React production dependencies have zero reported advisories. `npm audit` flags 4 moderate transitive dev-only advisories in the CLI tool chain (`drizzle-kit` -> `@esbuild-kit/esm-loader` -> `@esbuild-kit/core-utils` -> `esbuild <=0.24.2`), which is never loaded in the production server or browser bundle. |

## PoC Verification

### Persistent HttpOnly Cookie Session & Cross-Site Mutation Protection
#### Summary
| Field | Value |
|---|---|
| Issue Type | In-Memory Token Loss on Reload & Cookie Mutation Defense |
| Impact | High |
| Affected File | `src/server/middleware/auth.ts:60-198`, `src/server/routes/auth.ts:128-360`, `src/lib/api.ts:1-60` |
| Test Scenario | Sign in via `POST /api/auth/demo-login`, reload via `GET /api/auth/me` using only the `HttpOnly` cookie, submit a mutation missing `X-CSRF-Token` or with a forged `Origin`, then `POST /api/auth/logout`. |

#### How It Was Fixed
Sign-in sets `lid_session` (`HttpOnly`, `SameSite=Lax` over localhost HTTP or `SameSite=None; Secure; Partitioned` over HTTPS) and session-bound `lid_csrf`, removes raw session tokens from JSON responses, restores sessions cleanly on page reload via `/api/auth/me`, enforces `Origin` + `X-CSRF-Token` + `X-Requested-With` on cookie mutations, and revokes/clears cookies on logout, password change, and user deactivation.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Client signs in via `/api/auth/demo-login` (`routes/auth.ts:285`) | Sets `HttpOnly` `lid_session` + `lid_csrf` cookies; JSON omits `token` |
| 2 | Browser reloads and calls `GET /api/auth/me` (`AuthContext.tsx:72`) | Cookie authenticates user and restores `user` + `csrfToken` cleanly |
| 3 | Mutation omits `X-CSRF-Token` or uses cross-origin `Origin` (`middleware/auth.ts:127-196`) | **Blocked Safely** (HTTP `403`, writes `ACCESS_DENIED` audit log) |
| 4 | Client posts `POST /api/auth/logout` and reloads | Server revokes session hash, expires cookies (`Max-Age=0`), subsequent `/me` returns `401` |

#### Conclusion
**Fix Verified** - Sessions persist seamlessly across browser reloads without exposing credentials to `localStorage`, `sessionStorage`, or JavaScript memory, while cookie mutations are protected against cross-site forgery.

### Unchecked Refund Requests Exceeding Verified Payments
#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Business-Rule Balance Ceiling & Linked Payment Validation |
| Impact | High |
| Affected File | `src/server/routes/payments.ts:555-584` |
| Test Scenario | `POST /api/payments/refunds` submitting `amountBdt: 50000` for patient `pat-6` / treatment `trt-7`, whose total verified payment (`pay-8`) is `৳35,000`. |

#### How It Was Fixed
Before creating a refund record, the server sums all `Verified` payments minus all `Verified` and `Pending Verification` refunds for the service/treatment, verifies any supplied `paymentId` is `Verified` and belongs to the same patient and service, and rejects excess amounts with HTTP `409`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Authenticated request hits `POST /api/payments/refunds` (`payments.ts:533`) | `refundCreateSchema` validates numeric positivity and required reason |
| 2 | Transaction queries linked `paymentId` (`payments.ts:555-565`) and calculates `maxRefundablePaisa` (`payments.ts:568-579`) | `maxRefundablePaisa` evaluates to `3500000` paisa (`৳35,000`) |
| 3 | `amountPaisa > maxRefundablePaisa` (`5000000 > 3500000`) triggers explicit error (`payments.ts:580-584`) | **Handled Safely** (HTTP `409`, transaction rolled back, verified in HTTP workflow test) |

#### Conclusion
**Fix Verified** - Refunds can no longer exceed verified net collections for a treatment package or reference unverified/foreign payments.

### Concurrent Appointment Slot Double-Booking & Maintenance Machine Assignment
#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Transaction Date Lock & Maintenance Check on Reschedule |
| Impact | High |
| Affected File | `src/server/routes/appointments.ts:81,181-184,211` and `src/server/store/postgresStore.ts:2438` |
| Test Scenario | Creating an overlapping appointment on `mch-2` (`14:30`, overlapping `apt-3` at `14:00–15:00`) and patching `apt-4` to switch `machineId` to `mch-4` (`Maintenance`). |

#### How It Was Fixed
Appointment writes acquire deterministic per-date transaction advisory locks (`pg_advisory_xact_lock(hashtext('apt:' || $1))` in sorted date order on `PATCH`), re-validate patient/machine/staff/doctor/cabin overlaps inside the lock, and block assigning any machine in `Maintenance` status.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `POST /api/appointments` or `PATCH /api/appointments/:id` starts DB transaction | Calls `acquireAppointmentDateLock()` (`appointments.ts:81`, `183`) |
| 2 | Checks `nextMachine.status === 'Maintenance'` (`appointments.ts:91, 211`) | Blocks `mch-4` (`Maintenance`) with explicit conflict error |
| 3 | Calls `validateAppointmentSlot()` (`appointments.ts:98, 217`) | Detects overlapping machine/patient/staff interval and returns HTTP `409` (**Handled Safely**) |

#### Conclusion
**Fix Verified** - Overlapping schedules and `Maintenance` suite assignments are blocked atomically on both initial booking and rescheduling.

### Unauthorized Super Admin Modification, Financial Data Scoping & Staff Salary Access
#### Summary
| Field | Value |
|---|---|
| Issue Type | Privileged Account Governance, Financial Data Scoping & Sensitive Salary Protection |
| Impact | High |
| Affected File | `src/server/routes/users.ts:55,132,334,555`, `src/server/routes/dashboard.ts:15`, `src/server/routes/patients.ts:44` |
| Test Scenario | `ADMIN` attempting `PATCH/DELETE /api/admin/users/usr-main-1`; clinical `EMPLOYEE` (Doctor without `payments.view`) requesting `/api/dashboard`, `/api/patients/:id/profile`, and blocked `/api/payments`. |

#### How It Was Fixed
`assertUserModificationAllowed()` rejects non-Super-Admin modifications or deletion attempts against `SUPER_ADMIN` with `403` and logs `MAIN_ADMIN_PROTECTION_BLOCKED`; staff salaries require `staff.view_salary`; and Dashboard/Patient 360° endpoints strip financial totals, expenses, and audit logs unless the caller holds `payments.view`, `expenses.view`, `seminars.view`, or `audit.view`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `ADMIN` calls `PATCH / DELETE /api/admin/users/usr-main-1` | `assertUserModificationAllowed` throws `Forbidden:` -> HTTP `403` + failure audit log |
| 2 | Clinical `DOCTOR` requests `GET /api/dashboard` & `GET /api/patients/pat-1/profile` | Financial KPIs/summaries return `null` and `payments`/`expenses`/`activityHistory` return `[]` (**Scoped Safely**) |
| 3 | Clinical `DOCTOR` requests `GET /api/payments`, `/api/expenses`, `/api/audit-logs`, or `MANAGER` patches `salaryBdt` | Blocked `403` (financial routes) or `salaryPaisa` omitted/retained (`staff`) |

#### Conclusion
**Fix Verified** - Super Admin ownership cannot be altered by other roles, and clinical staff cannot read or alter financial balances, clinic expenses, or payroll salaries without explicit permissions.
