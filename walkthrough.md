# Security Summary

**Reviewed Files**: 51
**Issues Resolved**: 12

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Session Timeout Enforcement | `src/server/routes/auth.ts` | 111, 197, 262 | Login, demo login, and first-run admin claim ignored `settings.sessionTimeoutMinutes` and hardcoded 8 hours. | Medium | Fixed | Session expiration now reads `settings.sessionTimeoutMinutes` inside the transaction before creating the hashed session record. |
| Refund Balance & Verification Controls | `src/server/routes/payments.ts` | 555, 579, 669 | Refund requests lacked a server-side ceiling against verified collections, did not verify linked `paymentId` ownership/status, and lacked a rejection endpoint. | High | Fixed | Enforced `verifiedPaidPaisa - committedRefundsPaisa` ceiling, verified linked `paymentId` belongs to the patient treatment and is `Verified`, and added `POST /api/payments/refunds/:id/reject` with mandatory reason and audit trail. |
| Concurrent Appointment Race Condition | `src/server/store/postgresStore.ts` | 1330 | Concurrent booking requests on the same date could inspect overlapping slots simultaneously before committing. | High | Fixed | Added per-date PostgreSQL transaction advisory locking (`pg_advisory_xact_lock`) and `FOR UPDATE` row locks on single-record finders. |
| Database Settings Update Scoping | `src/server/store/postgresStore.ts` | 619 | `updateSettings()` executed an unscoped `UPDATE clinic_settings` statement without a `WHERE` clause. | Medium | Fixed | Scoped updates explicitly with `WHERE id = (SELECT id FROM clinic_settings ORDER BY id ASC LIMIT 1)`. |
| Staff Salary Access & Mutation Guard | `src/server/routes/users.ts` | 55, 132, 144 | Needed consistent guarantee that staff without salary permission cannot read or overwrite `salaryPaisa` during profile updates. | Medium | Fixed | Enforced `hasPermission(actor, 'staff.view_salary')` on both `GET /api/admin/staff` (stripping `salaryPaisa`) and `PATCH /api/admin/staff/:id` (retaining existing salary unless authorized). |
| Clinical Asset & Discontinued Treatment Guards | `src/server/routes/eecp.ts` | 233, 249, 382 | Sessions could potentially be logged against `Discontinued` packages or `Maintenance` machines, or with invalid time ordering (`endTime <= startTime`). | Medium | Fixed | Blocked session creation on `Discontinued` packages and `Maintenance` machines (in both EECP and Appointment updates) and validated `endTime > startTime`. |
| Unbounded Audit Export & Missing Snapshot Restore | `src/server/store/memoryStore.ts`, `postgresStore.ts` | 385, 2135 | `exportBackupSnapshot()` truncated audit logs to 500 entries and PostgreSQL `restoreBackupSnapshot()` was unimplemented. | High | Fixed | Removed audit truncation, added canonical key-sorted SHA-256 verification (`computeSha256`), and implemented transactional PostgreSQL restore with advisory locking while preserving append-only `audit_logs` and Main Admin protection. |
| Production Bootstrap & Password Isolation | `src/server/seed/demoData.ts`, `postgresStore.ts` | 78, 1533 | `MAIN_ADMIN_INITIAL_PASSWORD` was applied to all 7 demo users, and fresh databases seeded demo patients/financial records even when `ERP_ENV_MODE=production`. | High | Fixed | Restricted `MAIN_ADMIN_INITIAL_PASSWORD` strictly to `usr-main-1`, added clean `buildProductionDataset()` with zero demo clinical/financial rows, and enforced `ERP_ENV_MODE=production` at repository level. |
| Settings Backup Metadata Scoping | `src/server/routes/settings.ts` | 41 | `GET /api/settings` returned backup records to any authenticated user without checking `backup.manage`. | Low | Fixed | Filtered `backups` in `GET /api/settings` so only users with `backup.manage` receive backup history. |
| PostgreSQL Cold-Start Race & Schema Parity | `src/db/schema.ts`, `0001_initial_schema.sql`, `postgresStore.ts` | 45, 404 | Cold-start schema/seed initialization lacked an advisory lock, `0001_initial_schema.sql` lacked 23 indexes from `schema.ts`, and `users` lacked `uq_single_main_admin`. | Medium | Fixed | Added `initPromise` + `pg_advisory_lock` in `ensureInitialized()` and synchronized all 20 tables and indexes 1:1 between `schema.ts` and `0001_initial_schema.sql`. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Password & Session Token Hashing | `src/server/crypto.ts` | Passwords use random 16-byte salts with `crypto.scryptSync` and timing-safe comparison (`crypto.timingSafeEqual`). Session tokens use 32-byte CSPRNG tokens hashed with HMAC-SHA256 before storage. |
| Authentication & Role Permissions | `src/server/middleware/auth.ts` | Every protected API route requires `requireAuth` (validates hashed Bearer token, non-revoked, non-expired, active user) and `requirePermission`, logging `ACCESS_DENIED` on failure. |
| Main Admin Ownership Protection | `src/shared/rbac.ts`, `0001_initial_schema.sql` | `assertUserModificationAllowed` blocks any non-Main-Admin from modifying, suspending, deactivating, demoting, or stripping permissions of the Main Admin, plus PostgreSQL trigger `trg_protect_main_admin` and partial unique index `uq_single_main_admin`. |
| SQL Injection Prevention | `src/server/store/postgresStore.ts` | All PostgreSQL queries use `$1, $2, ...` parameterized bindings via `pg` (`node-postgres`); zero dynamic SQL string interpolation of user input. |
| Bank & MFS Account Masking | `src/server/crypto.ts` | Full account numbers are masked via `maskAccountNumber` on the server so only masked strings and last-4 digits are persisted and displayed. |
| Append-Only Audit Trail | `src/db/migrations/0001_initial_schema.sql` | PostgreSQL trigger `trg_audit_logs_immutable` blocks `UPDATE` and `DELETE` on `audit_logs`; no destructive edit/delete endpoints exist for audit logs or verified financial records. |
| Rate Limiting & Security Headers | `src/server/app.ts` | `/api/auth` routes enforce IP rate limiting (`60` requests/min via `express-rate-limit`), and responses set `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Permissions-Policy`. |
| Dependency Audit (`bun audit`) | `bun.lock`, `package.json` | Dev-only CLI tool `drizzle-kit` moved to `devDependencies`. Runtime dependencies have zero advisories; `bun audit` reports 1 moderate transitive dev-only advisory (`drizzle-kit > @esbuild-kit/esm-loader > @esbuild-kit/core-utils > esbuild@0.18.20`, unreached at runtime). |

## PoC Verification

### Unchecked Refund Requests Exceeding Verified Payments
#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Business-Rule Balance Ceiling & Linked Payment Validation |
| Impact | High |
| Affected File | `src/server/routes/payments.ts:555-584` |
| Test Scenario | `POST /api/payments/refunds` submitting `amountBdt: 50000` for patient `pat-6` / treatment `trt-7`, whose total verified payment (`pay-8`) is `৳35,000`. |

#### How It Was Fixed
Before creating a refund record, the server sums all `Verified` payments minus all `Verified` and `Pending Verification` refunds for the treatment, verifies any supplied `paymentId` is `Verified` and belongs to the same patient and treatment, and rejects excess amounts with HTTP `409`.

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
| Affected File | `src/server/routes/appointments.ts:81,181-184,211` and `src/server/store/postgresStore.ts:1308` |
| Test Scenario | Creating an overlapping appointment on `mch-2` (`14:30`, overlapping `apt-3` at `14:00–15:00`) and patching `apt-4` to switch `machineId` to `mch-4` (`Maintenance`). |

#### How It Was Fixed
Appointment writes acquire deterministic per-date transaction advisory locks (`pg_advisory_xact_lock(hashtext('apt:' || $1))` in sorted date order on `PATCH`), re-validate patient/machine/staff overlaps inside the lock, and block assigning any machine in `Maintenance` status.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `POST /api/appointments` or `PATCH /api/appointments/:id` starts DB transaction | Calls `acquireAppointmentDateLock()` (`appointments.ts:81`, `183`) |
| 2 | Checks `nextMachine.status === 'Maintenance'` (`appointments.ts:91, 211`) | Blocks `mch-4` (`Maintenance`) with explicit conflict error |
| 3 | Calls `validateAppointmentSlot()` (`appointments.ts:98, 217`) | Detects overlapping machine/patient/staff interval and returns HTTP `409` (**Handled Safely**) |

#### Conclusion
**Fix Verified** - Overlapping schedules and `Maintenance` suite assignments are blocked atomically on both initial booking and rescheduling.

### Unauthorized Main Admin Modification & Non-Salary Staff Payroll Access
#### Summary
| Field | Value |
|---|---|
| Issue Type | Privileged Account Governance & Sensitive Salary Exposure Check |
| Impact | High |
| Affected File | `src/server/routes/users.ts:55,132,293,408` and `src/shared/rbac.ts:142` |
| Test Scenario | `SYSTEM_ADMIN` attempting `PATCH /api/admin/users/usr-main-1` (`status: 'Inactive'`) and `DELETE /api/admin/users/usr-main-1`; `CLINIC_MANAGER` reading and patching `stf-8` with `salaryBdt: 999999` without `staff.view_salary`. |

#### How It Was Fixed
`assertUserModificationAllowed()` rejects non-Main-Admin modifications or deletion attempts against the Main Admin with `403` and writes a `MAIN_ADMIN_PROTECTION_BLOCKED` audit entry. On staff endpoints, `salaryPaisa` is stripped from responses and ignored on `PATCH` unless `hasPermission(actor, 'staff.view_salary')` holds.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `SYSTEM_ADMIN` calls `PATCH / DELETE /api/admin/users/usr-main-1` | `assertUserModificationAllowed` throws `Forbidden:` (`users.ts:293, 408`) -> HTTP `403` + failure audit log |
| 2 | `CLINIC_MANAGER` calls `GET /api/admin/staff` and `PATCH /api/admin/staff/stf-8` | `salaryPaisa` is omitted (`users.ts:57, 177`) and `existing.salaryPaisa` is retained (`users.ts:144-146`) |
| 3 | Main Admin reads `stf-8` afterward | **Handled Safely** (salary remains unchanged at `৳29,000`) |

#### Conclusion
**Fix Verified** - Main Admin ownership cannot be altered by other administrators, and staff salary figures remain protected from unauthorized read or write access.
