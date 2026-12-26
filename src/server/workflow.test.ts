import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Pool, PoolClient } from 'pg';
import { createApiApp } from './app.ts';
import { computeSha256, hashPassword, verifyPassword } from './crypto.ts';
import { resolvePostgresEnvConfig } from '../db/pool.ts';
import { buildDemoDataset, buildInitialDataset, buildProductionDataset, upcastBackupSnapshot } from './seed/demoData.ts';
import { getRepository, isProductionRuntime, setRepositoryForTesting } from './store/index.ts';
import { MemoryPreviewRepository } from './store/memoryStore.ts';
import { PostgresRepository } from './store/postgresStore.ts';

import { bdtToPaisa, calculateRemainingBalancePaisa } from '../shared/money.ts';
import { countCompletedProgress, validateSessionStateTransition, validateTreatmentCompletion } from '../shared/eecpRules.ts';
import { validateAppointmentSlot } from '../shared/scheduling.ts';
import { addCalendarDaysIso, addCalendarMonthsIso, getDhakaDateIso } from '../shared/date.ts';
import { assertUserModificationAllowed, toCanonicalRole } from '../shared/rbac.ts';

const TEST_FIXTURE_PASSWORD = 'WorkflowFixture#2026';
const TEST_FIXTURE_HASH = hashPassword(TEST_FIXTURE_PASSWORD);

function createFixtureRepo(): MemoryPreviewRepository {
  const ds = buildDemoDataset();
  ds.users = ds.users.map((u) => ({ ...u, passwordHash: TEST_FIXTURE_HASH }));
  return new MemoryPreviewRepository(ds);
}

interface TestSession {
  cookieHeader: string;
  csrfToken: string;
}

function extractTestSession(res: Response, data: Record<string, any>): TestSession {
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  const cookiePairs = setCookies
    .map((raw) => raw.split(';')[0]?.trim())
    .filter((pair): pair is string => Boolean(pair && !pair.endsWith('=')));
  return {
    cookieHeader: cookiePairs.join('; '),
    csrfToken: String(data.csrfToken ?? ''),
  };
}

test('Transactional rollback restores state on EECP duplicate completed session failure', async () => {
  const repo = createFixtureRepo();

  // Attempt to record duplicate session #1 as Completed on trt-3 (already has 1..28 Completed)
  await assert.rejects(
    async () => {
      await repo.withTransaction(async (tx) => {
        const trt = await tx.findTreatmentById('trt-3');
        assert.ok(trt);
        const sessions = await tx.listSessions(trt.id);

        // Mutate treatment first, then fail on validation -> rollback should revert!
        await tx.updateTreatment({ ...trt, status: 'On Hold' });

        validateSessionStateTransition({
          existingSessions: sessions,
          sessionNumber: 1,
          nextStatus: 'Completed',
        });
      });
    },
    /already recorded as Completed/,
  );

  // Verify transaction rolled back cleanly
  const trtAfter = await repo.withTransaction(async (tx) => tx.findTreatmentById('trt-3'));
  assert.equal(trtAfter?.status, 'Active');
});

test('Payment duplicate External TrxID is rejected across Pending, Verified, and Rejected', async () => {
  const repo = createFixtureRepo();

  // pay-6 has providerId='mfs-1', externalTrxId='BKH5T8L99P', status='Pending Verification'
  await assert.rejects(
    async () => {
      await repo.withTransaction(async (tx) => {
        await tx.insertPayment({
          id: 'pay-dup-test',
          paymentCode: 'PAY-9999',
          receiptNumber: 'LHC-RCP-9999',
          patientId: 'pat-4',
          patientCode: 'LHC-P-1004',
          patientName: 'Monirul Hoque',
          treatmentId: 'trt-5',
          paymentDatetime: '2026-12-10T12:00',
          amountPaisa: bdtToPaisa(10000),
          paymentMethod: 'bKash/MFS',
          providerType: 'MFS',
          providerId: 'mfs-1',
          providerSnapshot: null,
          externalTrxId: 'bkh5t8l99p', // case-insensitive duplicate!
          maskedSenderAccount: '019****0104',
          previousBalancePaisa: bdtToPaisa(85000),
          remainingBalanceSnapshotPaisa: bdtToPaisa(85000),
          receivedById: 'usr-rec-1',
          receivedByName: 'Sadia Afrin',
          verificationStatus: 'Pending Verification',
          verifiedById: null,
          verifiedByName: null,
          verifiedAt: null,
          rejectionReason: '',
          remarks: '',
          createdAt: new Date().toISOString(),
        });
      });
    },
    /Duplicate External TrxID/,
  );
});

test('Financial balance ignores Pending and Rejected payments and includes Verified Refunds', async () => {
  const repo = createFixtureRepo();
  await repo.withTransaction(async (tx) => {
    const trt2 = await tx.findTreatmentById('trt-2');
    assert.ok(trt2);
    const payments = (await tx.listPayments()).filter((p) => p.treatmentId === 'trt-2');
    const refunds = (await tx.listRefunds()).filter((r) => r.treatmentId === 'trt-2');

    const verifiedPaid = payments
      .filter((p) => p.verificationStatus === 'Verified')
      .reduce((acc, p) => acc + p.amountPaisa, 0);
    const verifiedRefund = refunds
      .filter((r) => r.verificationStatus === 'Verified')
      .reduce((acc, r) => acc + r.amountPaisa, 0);

    // trt-2 net 95,000 - paid 95,000 + verified refund 5,000 = 5,000 due
    const rem = calculateRemainingBalancePaisa({
      netPackagePaisa: trt2.netPackagePaisa,
      verifiedPaymentsPaisa: verifiedPaid,
      verifiedRefundsPaisa: verifiedRefund,
    });
    assert.equal(rem, bdtToPaisa(5000));
  });
});

test('Seeded demo dataset satisfies 35-session milestones, appointment conflicts, and Main Admin protection', async () => {
  const repo = createFixtureRepo();
  await repo.withTransaction(async (tx) => {
    const treatments = await tx.listTreatments();
    const sessions = await tx.listSessions();
    const progresses = treatments.map((t) =>
      countCompletedProgress(sessions.filter((s) => s.treatmentId === t.id)),
    );
    for (const expected of [0, 8, 18, 28, 35]) {
      assert.ok(progresses.includes(expected), `Expected milestone ${expected}/35 in demo data`);
    }

    const trt3 = await tx.findTreatmentById('trt-3'); // 28/35
    assert.ok(trt3);
    assert.throws(() => {
      validateTreatmentCompletion({
        nextStatus: 'Completed',
        sessions: sessions.filter((s) => s.treatmentId === 'trt-3'),
      });
    }, /until 35 valid Completed sessions/);

    const users = await tx.listUsers();
    const mainAdmin = users.find((u) => u.isMainAdmin)!;
    const adminUser = users.find((u) => u.role === 'ADMIN')!;
    assert.throws(() => {
      assertUserModificationAllowed({
        actor: adminUser,
        target: mainAdmin,
        allUsers: users,
        nextStatus: 'Inactive',
      });
    }, /Super Admin/);

    const appointments = await tx.listAppointments();
    const settings = await tx.getSettings();
    const todayApt = appointments[0];
    assert.throws(() => {
      validateAppointmentSlot({
        candidate: {
          patientId: 'pat-9',
          machineId: todayApt.machineId,
          appointmentDate: todayApt.appointmentDate,
          startTime: todayApt.startTime,
          durationMinutes: 60,
        },
        existingAppointments: appointments,
        settings,
      });
    }, /Machine conflict/);
  });
});

test('HTTP API workflows enforce RBAC, Main Admin guard, EECP integrity, payment/refund rules, appointments, and audit trail', async () => {
  const repo = createFixtureRepo();
  setRepositoryForTesting(repo);
  const app = createApiApp({ disableRateLimit: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    async function api(path: string, opts: RequestInit = {}, session?: TestSession) {
      const headers = new Headers(opts.headers);
      headers.set('X-Requested-With', 'XMLHttpRequest');
      if (!headers.has('Content-Type') && opts.body) {
        headers.set('Content-Type', 'application/json');
      }
      if (session) {
        if (session.cookieHeader) headers.set('Cookie', session.cookieHeader);
        const method = (opts.method ?? 'GET').toUpperCase();
        if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && session.csrfToken) {
          headers.set('X-CSRF-Token', session.csrfToken);
        }
      }
      const res = await fetch(`${baseUrl}${path}`, { ...opts, headers });
      const data = (await res.json()) as Record<string, any>;
      return { status: res.status, data, session: extractTestSession(res, data) };
    }

    // 1. Health check & unauthenticated guard
    const health = await api('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);

    const unauth = await api('/api/patients');
    assert.equal(unauth.status, 401);

    // 2. Password logins (demo-login endpoint removed)
    const removedDemoLogin = await api('/api/auth/demo-login', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-main-1' }),
    });
    assert.equal(removedDemoLogin.status, 404);

    const passwordLogin = async (userId: string) => {
      const target = await repo.withTransaction((tx) => tx.findUserById(userId));
      assert.ok(target);
      const res = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: target.email, password: TEST_FIXTURE_PASSWORD }),
      });
      assert.equal(res.status, 200);
      assert.equal(res.data.token, undefined);
      return res.session;
    };

    const mainToken = await passwordLogin('usr-main-1');
    const recToken = await passwordLogin('usr-rec-1');
    const sysToken = await passwordLogin('usr-sys-1');
    const mgrToken = await passwordLogin('usr-mgr-1');

    // 3. RBAC enforcement + audit trail on denied call
    const deniedUsers = await api('/api/admin/users', {}, recToken);
    assert.equal(deniedUsers.status, 403);

    const deniedVerify = await api('/api/payments/pay-6/verify', { method: 'POST' }, recToken);
    assert.equal(deniedVerify.status, 403);

    const auditAfterDeny = await api('/api/audit-logs?success=false', {}, mainToken);
    assert.equal(auditAfterDeny.status, 200);
    assert.ok(
      auditAfterDeny.data.logs.some((l: any) => l.action === 'ACCESS_DENIED' && l.userId === 'usr-rec-1'),
      'Expected ACCESS_DENIED audit entry for unauthorized receptionist action',
    );

    // 4. Main Admin governance guard
    const modMainBySys = await api(
      '/api/admin/users/usr-main-1',
      { method: 'PATCH', body: JSON.stringify({ status: 'Inactive' }) },
      sysToken,
    );
    assert.equal(modMainBySys.status, 403);

    const delMainBySys = await api('/api/admin/users/usr-main-1', { method: 'DELETE' }, sysToken);
    assert.equal(delMainBySys.status, 403);

    // 5. EECP maintenance machine guard, time order guard, and 35-session completion gate
    const today = getDhakaDateIso(0);
    const eecpMaint = await api(
      '/api/eecp/sessions',
      {
        method: 'POST',
        body: JSON.stringify({
          treatmentId: 'trt-3',
          sessionNumber: 29,
          sessionDate: today,
          startTime: '12:00',
          endTime: '13:00',
          machineId: 'mch-4', // Maintenance
          preBp: '130/80',
          postBp: '120/76',
          dsRatio: '1.25',
          status: 'Completed',
          notes: 'Test maintenance block',
        }),
      },
      mainToken,
    );
    assert.equal(eecpMaint.status, 409);
    assert.match(eecpMaint.data.error, /Maintenance/);

    const eecpBadTime = await api(
      '/api/eecp/sessions',
      {
        method: 'POST',
        body: JSON.stringify({
          treatmentId: 'trt-3',
          sessionNumber: 29,
          sessionDate: today,
          startTime: '14:00',
          endTime: '13:00',
          machineId: 'mch-2',
          preBp: '130/80',
          postBp: '120/76',
          dsRatio: '1.25',
          status: 'Completed',
          notes: 'Test time order',
        }),
      },
      mainToken,
    );
    assert.equal(eecpBadTime.status, 409);
    assert.match(eecpBadTime.data.error, /after start time/);

    const eecpEarlyComplete = await api(
      '/api/eecp/treatments/trt-3/status',
      { method: 'PATCH', body: JSON.stringify({ status: 'Completed' }) },
      mainToken,
    );
    assert.equal(eecpEarlyComplete.status, 409);
    assert.match(eecpEarlyComplete.data.error, /35 valid Completed sessions/);

    // 6. Payments: duplicate Provider+TrxID blocked, refund ceiling + rejection, installment PATCH
    const dupPay = await api(
      '/api/payments',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-4',
          treatmentId: 'trt-5',
          paymentDatetime: `${today}T12:00`,
          amountBdt: 5000,
          paymentMethod: 'bKash/MFS',
          providerId: 'mfs-1',
          externalTrxId: 'bkh5t8l99p',
          maskedSenderAccount: '019****0104',
          remarks: 'Duplicate test',
        }),
      },
      mainToken,
    );
    assert.equal(dupPay.status, 409);
    assert.match(dupPay.data.error, /Duplicate External TrxID/);

    // Refund ceiling check (pat-6 / trt-7 has pay-8 verified 35,000 BDT)
    const excessRefund = await api(
      '/api/payments/refunds',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-6',
          treatmentId: 'trt-7',
          paymentId: 'pay-8',
          refundDate: today,
          amountBdt: 50000,
          refundMethod: 'Cash',
          reason: 'Exceeds verified paid amount',
        }),
      },
      mainToken,
    );
    assert.equal(excessRefund.status, 409);
    assert.match(excessRefund.data.error, /exceeds refundable verified balance/);

    // Create valid refund then reject it with reason
    const createdRefund = await api(
      '/api/payments/refunds',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-6',
          treatmentId: 'trt-7',
          paymentId: 'pay-8',
          refundDate: today,
          amountBdt: 2000,
          refundMethod: 'Cash',
          reason: 'Duplicate billing adjustment check',
        }),
      },
      mainToken,
    );
    assert.equal(createdRefund.status, 201);
    const rejectedRefund = await api(
      `/api/payments/refunds/${createdRefund.data.refund.id}/reject`,
      {
        method: 'POST',
        body: JSON.stringify({ reason: 'Adjustment superseded by installment credit' }),
      },
      mainToken,
    );
    assert.equal(rejectedRefund.status, 200);
    assert.equal(rejectedRefund.data.refund.verificationStatus, 'Rejected');

    // Update installment status
    const insUpdated = await api(
      '/api/payments/installments/ins-3',
      { method: 'PATCH', body: JSON.stringify({ status: 'Paid' }) },
      mainToken,
    );
    assert.equal(insUpdated.status, 200);
    assert.equal(insUpdated.data.installment.status, 'Paid');

    // 7. Appointments: conflict detection & Maintenance machine block on PATCH
    const aptConflict = await api(
      '/api/appointments',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-9',
          machineId: 'mch-2',
          staffId: 'stf-8',
          appointmentDate: today,
          startTime: '14:30',
          durationMinutes: 60,
          appointmentType: 'EECP Session',
          notes: 'Overlaps apt-3 (14:00-15:00 on mch-2)',
        }),
      },
      mainToken,
    );
    assert.equal(aptConflict.status, 409);
    assert.match(aptConflict.data.error, /Machine conflict/);

    const aptMaintPatch = await api(
      '/api/appointments/apt-4',
      { method: 'PATCH', body: JSON.stringify({ machineId: 'mch-4' }) },
      mainToken,
    );
    assert.equal(aptMaintPatch.status, 409);
    assert.match(aptMaintPatch.data.error, /Maintenance/);

    // 8. Seminars PATCH & Staff salary stripping
    const semPatch = await api(
      '/api/seminars/sem-5',
      { method: 'PATCH', body: JSON.stringify({ status: 'Ongoing' }) },
      mainToken,
    );
    assert.equal(semPatch.status, 200);
    assert.equal(semPatch.data.seminar.status, 'Ongoing');

    const staffRecDenied = await api('/api/admin/staff', {}, recToken);
    assert.equal(staffRecDenied.status, 403);

    const staffMgrView = await api('/api/admin/staff', {}, mgrToken);
    assert.equal(staffMgrView.status, 200);
    assert.equal(staffMgrView.data.canViewSalary, false);
    assert.equal(staffMgrView.data.staff[0].salaryPaisa, undefined);

    const staffMgrPatch = await api(
      '/api/admin/staff/stf-8',
      { method: 'PATCH', body: JSON.stringify({ notes: 'Morning/Afternoon flex', salaryBdt: 999999 }) },
      mgrToken,
    );
    assert.equal(staffMgrPatch.status, 200);
    assert.equal(staffMgrPatch.data.staff.salaryPaisa, undefined);

    const staffMainVerify = await api('/api/admin/staff', {}, mainToken);
    const stf8After = staffMainVerify.data.staff.find((s: any) => s.id === 'stf-8');
    assert.equal(stf8After.salaryPaisa, bdtToPaisa(29000));

    // 9. Reports date range validation & Backup creation + missing snapshot restore handling
    const badReport = await api('/api/reports?from=2026-12-20&to=2026-12-01', {}, mainToken);
    assert.equal(badReport.status, 400);

    const bkpCreate = await api('/api/settings/backups', { method: 'POST' }, mainToken);
    assert.equal(bkpCreate.status, 201);

    // Demo reset endpoint is permanently removed (returns 404)
    const removedResetSys = await api(
      '/api/settings/reset-demo',
      { method: 'POST', body: JSON.stringify({ confirmPhrase: 'RESET DEMO' }) },
      sysToken,
    );
    assert.equal(removedResetSys.status, 404);

    const removedResetMain = await api(
      '/api/settings/reset-demo',
      { method: 'POST', body: JSON.stringify({ confirmPhrase: 'RESET DEMO' }) },
      mainToken,
    );
    assert.equal(removedResetMain.status, 404);

    // 10. Non-settings role receives 403 on GET /api/settings (logged to audit), while Main Admin gets backups
    const settingsRec = await api('/api/settings', {}, recToken);
    assert.equal(settingsRec.status, 403);

    const settingsMain = await api('/api/settings', {}, mainToken);
    assert.equal(settingsMain.status, 200);
    assert.ok(settingsMain.data.backups.length >= 1);

    // 11. Manual backup snapshot create & verified restore round-trip
    const bkpAfterReset = await api('/api/settings/backups', { method: 'POST' }, mainToken);
    assert.equal(bkpAfterReset.status, 201);
    const createdBackupId = bkpAfterReset.data.backup.id as string;

    const patUpdate = await api(
      '/api/patients/pat-1',
      { method: 'PATCH', body: JSON.stringify({ clinicalNotes: 'TEMPORARY_BEFORE_RESTORE' }) },
      mainToken,
    );
    assert.equal(patUpdate.status, 200);

    const restored = await api(
      `/api/settings/backups/${createdBackupId}/restore`,
      { method: 'POST', body: JSON.stringify({ confirmPhrase: 'CONFIRM RESTORE' }) },
      mainToken,
    );
    assert.equal(restored.status, 200);

    const patAfterRestore = await api('/api/patients/pat-1/profile', {}, mainToken);
    assert.equal(patAfterRestore.status, 200);
    assert.notEqual(patAfterRestore.data.patient.clinicalNotes, 'TEMPORARY_BEFORE_RESTORE');
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
    setRepositoryForTesting(null);
  }
});

test('PostgreSQL Drizzle schema and SQL migrations (0001 + 0002 + 0004) define exact 30 tables, triggers, and matching indexes', () => {
  const schemaText = fs.readFileSync(path.resolve(process.cwd(), 'src/db/schema.ts'), 'utf8');
  const migration0001 = fs.readFileSync(
    path.resolve(process.cwd(), 'src/db/migrations/0001_initial_schema.sql'),
    'utf8',
  );
  const migration0002 = fs.readFileSync(
    path.resolve(process.cwd(), 'src/db/migrations/0002_service_expansion.sql'),
    'utf8',
  );
  const migration0004 = fs.readFileSync(
    path.resolve(process.cwd(), 'src/db/migrations/0004_auth_security_upgrade.sql'),
    'utf8',
  );
  const migration0007 = fs.readFileSync(
    path.resolve(process.cwd(), 'src/db/migrations/0007_receipt_voucher_redesign.sql'),
    'utf8',
  );

  const schemaTables = Array.from(schemaText.matchAll(/pgTable\(\s*'([^']+)'/g)).map((m) => m[1]);
  const sqlTables0001 = Array.from(
    migration0001.matchAll(/CREATE TABLE IF NOT EXISTS\s+([a-z_]+)/g),
  ).map((m) => m[1]);
  const sqlTables0002 = Array.from(
    migration0002.matchAll(/CREATE TABLE IF NOT EXISTS\s+([a-z_]+)/g),
  ).map((m) => m[1]);
  const sqlTables0004 = Array.from(
    migration0004.matchAll(/CREATE TABLE IF NOT EXISTS\s+([a-z_]+)/g),
  ).map((m) => m[1]);
  const sqlTables0007 = Array.from(
    migration0007.matchAll(/CREATE TABLE IF NOT EXISTS\s+([a-z_]+)/g),
  ).map((m) => m[1]);
  const combinedSqlTables = [...sqlTables0001, ...sqlTables0002, ...sqlTables0004, ...sqlTables0007];

  assert.equal(sqlTables0001.length, 20);
  assert.equal(sqlTables0002.length, 7);
  assert.equal(sqlTables0004.length, 3);
  assert.equal(sqlTables0007.length, 1);
  assert.deepEqual(sqlTables0007, ['document_sequences']);
  assert.deepEqual(sqlTables0002, [
    'cabins',
    'doctors',
    'expense_categories',
    'service_enrollments',
    'detox_sessions',
    'diet_cards',
    'diet_daily_logs',
  ]);
  assert.deepEqual(sqlTables0004, [
    'email_verification_otps',
    'password_reset_tokens',
    'account_recovery_events',
  ]);
  assert.equal(schemaTables.length, 31);
  assert.deepEqual([...schemaTables].sort(), [...combinedSqlTables].sort());

  const schemaIndexes = Array.from(
    schemaText.matchAll(/(?:uniqueIndex|index)\(\s*'([^']+)'/g),
  ).map((m) => m[1]);
  const combinedSql = `${migration0001}\n${migration0002}\n${migration0004}\n${migration0007}`;
  const sqlIndexes = Array.from(
    combinedSql.matchAll(/CREATE (?:UNIQUE )?INDEX IF NOT EXISTS\s+([a-z_]+)/g),
  ).map((m) => m[1]);

  const migration0006 = fs.readFileSync(
    path.resolve(process.cwd(), 'src/db/migrations/0006_multi_super_admin.sql'),
    'utf8',
  );
  const droppedIndexes = new Set(
    Array.from(
      migration0006.matchAll(/DROP INDEX IF EXISTS\s+([a-z_]+)/g),
    ).map((m) => m[1]),
  );

  for (const idxName of schemaIndexes) {
    assert.ok(sqlIndexes.includes(idxName), `SQL migrations missing index ${idxName}`);
  }
  for (const idxName of sqlIndexes) {
    if (droppedIndexes.has(idxName)) continue;
    assert.ok(schemaIndexes.includes(idxName), `Drizzle schema missing index ${idxName}`);
  }

  assert.match(migration0001, /CREATE TRIGGER trg_audit_logs_immutable/);
  assert.match(migration0002, /CREATE TRIGGER trg_protect_main_admin/);
  assert.match(migration0001, /uq_single_main_admin/);
  assert.match(migration0002, /uq_single_super_admin/);
  assert.match(migration0006, /DROP INDEX IF EXISTS uq_single_super_admin/);
  assert.match(migration0006, /permission_version/);
  assert.match(migration0002, /chk_users_role/);
  assert.match(migration0002, /uq_detox_completed_session_per_enrollment/);
  assert.match(migration0002, /uq_diet_daily_log_card_date/);
  assert.match(migration0002, /chk_appointments_eecp_requires_machine/);
  assert.match(migration0002, /chk_eecp_sessions_v2_duration/);
  assert.match(migration0002, /ALTER TABLE payments ALTER COLUMN treatment_id DROP NOT NULL/);
  assert.match(migration0002, /ALTER TABLE installment_plans ALTER COLUMN treatment_id DROP NOT NULL/);
  assert.match(migration0002, /ALTER TABLE refunds ALTER COLUMN treatment_id DROP NOT NULL/);
  assert.match(migration0002, /ALTER TABLE expenses ALTER COLUMN category_id SET NOT NULL/);
  assert.match(migration0007, /CREATE TABLE IF NOT EXISTS document_sequences/);
});

test('PostgreSQL env resolution supports DATABASE_URL, PG* variables, and SQL_* fallback', () => {
  const fromUrl = resolvePostgresEnvConfig({
    DATABASE_URL: 'postgresql://erp_user:secret@db.host:5432/lid_db?sslmode=require',
  });
  assert.equal(fromUrl.source, 'DATABASE_URL');
  assert.equal(fromUrl.sslEnabled, true);

  const fromPg = resolvePostgresEnvConfig({
    PGHOST: '10.0.0.5',
    PGPORT: '5433',
    PGDATABASE: 'lid_heart',
    PGUSER: 'lid_app',
    PGPASSWORD: 'pw',
    PGSSLMODE: 'disable',
  });
  assert.equal(fromPg.source, 'PG*');
  assert.equal(fromPg.poolConfig?.port, 5433);
  assert.equal(fromPg.sslEnabled, false);

  const fromSql = resolvePostgresEnvConfig({
    SQL_HOST: '127.0.0.1',
    SQL_DB_NAME: 'lid_sql',
    SQL_USER: 'postgres',
    SQL_PASSWORD: 'pw',
    SQL_SSL: 'true',
  });
  assert.equal(fromSql.source, 'SQL_*');
  assert.equal(fromSql.sslEnabled, true);

  const none = resolvePostgresEnvConfig({});
  assert.equal(none.source, 'none');
  assert.equal(none.poolConfig, null);
});

test('Production seeding excludes demo patients/payments and isolates MAIN_ADMIN_INITIAL_PASSWORD', async () => {
  const prevMainPw = process.env['MAIN_ADMIN_INITIAL_PASSWORD'];
  const prevMode = process.env['ERP_ENV_MODE'];

  try {
    process.env['MAIN_ADMIN_INITIAL_PASSWORD'] = 'OwnerSecret#2026';
    const demo = buildDemoDataset();
    const demoMain = demo.users.find((u) => u.isMainAdmin)!;
    const demoAdmin = demo.users.find((u) => u.role === 'ADMIN')!;
    assert.ok(verifyPassword('OwnerSecret#2026', demoMain.passwordHash));
    assert.equal(demoAdmin.passwordHash, '');

    process.env['ERP_ENV_MODE'] = 'production';
    const prod = buildProductionDataset();
    assert.equal(prod.settings.environmentMode, 'production');
    assert.equal(prod.users.length, 1);
    assert.equal(prod.users[0].isMainAdmin, true);
    assert.equal(prod.patients.length, 0);
    assert.equal(prod.payments.length, 0);
    assert.equal(prod.expenses.length, 0);
    assert.equal(prod.backups.length, 0);

    // Verify HTTP guards enforce production mode when ERP_ENV_MODE=production
    const prodRepo = new MemoryPreviewRepository(prod);
    setRepositoryForTesting(prodRepo);
    const app = createApiApp({ disableRateLimit: true });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address();
      assert.ok(addr && typeof addr === 'object');
      const base = `http://127.0.0.1:${addr.port}`;

      const demoRes = await fetch(`${base}/api/auth/demo-login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: 'usr-main-1' }),
      });
      assert.equal(demoRes.status, 404);

      const loginRes = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ email: 'owner@lidheartcenter.com', password: 'OwnerSecret#2026' }),
      });
      assert.equal(loginRes.status, 200);
      const loginData = (await loginRes.json()) as Record<string, any>;
      const ownerSession = extractTestSession(loginRes, loginData);

      const resetRes = await fetch(`${base}/api/settings/reset-demo`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: ownerSession.cookieHeader,
          'X-CSRF-Token': ownerSession.csrfToken,
        },
        body: JSON.stringify({ confirmPhrase: 'RESET DEMO' }),
      });
      assert.equal(resetRes.status, 404);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
      setRepositoryForTesting(null);
    }
  } finally {
    if (prevMainPw === undefined) delete process.env['MAIN_ADMIN_INITIAL_PASSWORD'];
    else process.env['MAIN_ADMIN_INITIAL_PASSWORD'] = prevMainPw;
    if (prevMode === undefined) delete process.env['ERP_ENV_MODE'];
    else process.env['ERP_ENV_MODE'] = prevMode;
  }
});

test('Canonical SHA-256 is invariant across PostgreSQL JSONB key reordering', () => {
  const original = { b: 2, a: 1, nested: { z: 'last', a: 'first' } };
  const reorderedByJsonb = { nested: { a: 'first', z: 'last' }, a: 1, b: 2 };
  assert.equal(computeSha256(original), computeSha256(reorderedByJsonb));
});

test('PostgresRepository SQL layer acquires init/appointment locks, runs 0002 migration, handles v1->v2 backups, and rejects tampered backups (mock pool)', async () => {
  const executedQueries: Array<{ sql: string; params?: unknown[] }> = [];
  const demo = buildDemoDataset();
  // Simulate a pre-expansion v1 backup payload lacking schemaVersion=2 and new entity arrays
  const v1LegacySnapshot = {
    settings: {
      ...demo.settings,
      maxSessionsPerPackage: 35 as const,
    },
    mainAdminClaimed: demo.mainAdminClaimed,
    users: demo.users.map((u) => ({
      ...u,
      role: u.legacyRole ?? u.role,
    })),
    staff: demo.staff,
    machines: demo.machines,
    seminars: demo.seminars,
    seminarRegistrations: demo.seminarRegistrations,
    leadActivities: demo.leadActivities,
    patients: demo.patients,
    treatments: demo.treatments,
    sessions: demo.sessions,
    appointments: demo.appointments,
    bankProviders: demo.bankProviders,
    mfsProviders: demo.mfsProviders,
    payments: demo.payments,
    installments: demo.installments,
    refunds: demo.refunds,
    expenses: demo.expenses,
    auditLogs: demo.auditLogs,
    backups: demo.backups,
  };
  const validChecksum = computeSha256(v1LegacySnapshot);
  let throwOnSelectUsers = false;

  const mockClient = {
    query: async (sql: string, params?: unknown[]) => {
      executedQueries.push({ sql: sql.trim(), params });
      if (sql.includes('SELECT COUNT(*)::int AS cnt FROM clinic_settings')) {
        return { rows: [{ cnt: 1 }] };
      }
      if (sql.includes('SELECT environment_mode FROM clinic_settings')) {
        return { rows: [{ environment_mode: 'demo' }] };
      }
      if (sql.includes('SELECT id, checksum_sha256, snapshot_data FROM backups')) {
        return {
          rows: [
            {
              id: 'bkp-v1-valid',
              checksum_sha256: validChecksum,
              snapshot_data: v1LegacySnapshot,
            },
          ],
        };
      }
      if (sql.includes('FROM appointments a')) {
        return {
          rows: [
            {
              id: 'apt-consult-1',
              appointment_code: 'APT-0999',
              patient_id: 'pat-1',
              patient_name: 'Abdul Karim',
              patient_code: 'LHC-P-1001',
              treatment_id: null,
              service_enrollment_id: null,
              machine_id: null,
              machine_name: null,
              cabin_id: 'cab-4',
              cabin_name: 'Consultation Room 01',
              staff_id: 'stf-1',
              staff_name: 'Nusrat Jahan',
              doctor_id: 'stf-2',
              doctor_record_id: 'doc-stf-2',
              doctor_name: 'Dr. Farhana Rahman',
              appointment_date: '2026-12-12',
              start_time: '10:00',
              end_time: '10:30',
              duration_minutes: 30,
              appointment_type: 'Doctor Consultation',
              service_type: 'CONSULTATION',
              session_number: null,
              fee_policy_applied: 'Free First Month',
              consultation_fee_paisa: 0,
              status: 'Scheduled',
              notes: '',
              created_at: new Date('2026-12-12T04:00:00Z'),
              updated_at: new Date('2026-12-12T04:00:00Z'),
            },
          ],
        };
      }
      if (sql.includes('FROM users') && throwOnSelectUsers) {
        throw new Error('Simulated DB error');
      }
      return { rows: [] };
    },
    release: () => {},
  } as unknown as PoolClient;

  const mockPool = {
    connect: async () => mockClient,
    query: mockClient.query,
  } as unknown as Pool;

  const pgRepo = new PostgresRepository(mockPool);
  await pgRepo.withTransaction(async (tx) => {
    await tx.acquireAppointmentDateLock('2026-12-12');
    await tx.insertUser({
      id: 'usr-doc-mock',
      userCode: 'USR-901',
      name: 'Dr. Mock Physician',
      email: 'mockdoc@lidheartcenter.com',
      phone: '01711999901',
      passwordHash: 'hash',
      role: 'EMPLOYEE',
      legacyRole: 'DOCTOR',
      permissions: ['patients.view'],
      isMainAdmin: false,
      status: 'Active',
      createdAt: '2026-12-12T00:00:00Z',
      lastLogin: null,
    });
    const apts = await tx.listAppointments();
    assert.equal(apts.length, 1);
    assert.equal(apts[0].machineId, '');
    assert.equal(apts[0].serviceType, 'CONSULTATION');
  });

  assert.ok(executedQueries.some((q) => q.sql.includes("pg_advisory_lock(hashtext('lid_erp_init'))")));
  assert.ok(executedQueries.some((q) => q.sql.includes('Service Expansion & Role Consolidation Migration (0002)')));
  assert.ok(executedQueries.some((q) => q.sql.includes("pg_advisory_unlock(hashtext('lid_erp_init'))")));
  assert.ok(executedQueries.some((q) => q.sql.includes("pg_advisory_xact_lock(hashtext('apt:' || $1))")));
  assert.ok(executedQueries.some((q) => q.sql.includes('LEFT JOIN eecp_machines m')));
  const userInsertCall = executedQueries.find((q) => q.sql.startsWith('INSERT INTO users'));
  assert.ok(userInsertCall?.params);
  assert.equal(userInsertCall.params[6], 'EMPLOYEE');
  assert.equal(userInsertCall.params[7], 'DOCTOR');
  assert.ok(executedQueries.some((q) => q.sql === 'COMMIT'));

  // Verify transaction rollback on error
  executedQueries.length = 0;
  throwOnSelectUsers = true;
  await assert.rejects(
    async () => {
      await pgRepo.withTransaction(async (tx) => tx.listUsers());
    },
    /Simulated DB error/,
  );
  assert.ok(executedQueries.some((q) => q.sql === 'ROLLBACK'));
  throwOnSelectUsers = false;

  // Verify restoreBackupSnapshot validates original v1 SHA-256, upcasts cleanly, and preserves immutable audit_logs
  executedQueries.length = 0;
  await pgRepo.restoreBackupSnapshot(v1LegacySnapshot as unknown as typeof demo, 'bkp-v1-valid');
  assert.ok(executedQueries.some((q) => q.sql.includes("pg_advisory_xact_lock(hashtext('lid_erp_restore'))")));
  assert.ok(executedQueries.every((q) => !/^DELETE FROM audit_logs/i.test(q.sql)));
  assert.ok(executedQueries.some((q) => /DELETE FROM users WHERE is_main_admin = FALSE/.test(q.sql)));
  assert.ok(executedQueries.some((q) => q.sql.includes('DELETE FROM service_enrollments')));
  assert.ok(executedQueries.some((q) => q.sql.includes('INSERT INTO service_enrollments')));
  assert.ok(executedQueries.some((q) => q.sql.includes('ON CONFLICT (id) DO NOTHING')));
  assert.ok(executedQueries.some((q) => q.sql === "UPDATE backups SET status = 'Restored' WHERE id = $1"));

  // Verify tampered snapshot triggers checksum failure before touching tables
  const badPool = {
    connect: async () => ({
      query: async (sql: string) => {
        if (sql.includes('SELECT COUNT(*)::int AS cnt FROM clinic_settings')) {
          return { rows: [{ cnt: 1 }] };
        }
        if (sql.includes('SELECT id, checksum_sha256, snapshot_data FROM backups')) {
          return {
            rows: [
              {
                id: 'bkp-bad',
                checksum_sha256: '0000deadbeef',
                snapshot_data: v1LegacySnapshot,
              },
            ],
          };
        }
        return { rows: [] };
      },
      release: () => {},
    }),
  } as unknown as Pool;
  const badPgRepo = new PostgresRepository(badPool);
  await assert.rejects(
    async () => badPgRepo.restoreBackupSnapshot(v1LegacySnapshot as unknown as typeof demo, 'bkp-bad'),
    /SHA-256 checksum mismatch/,
  );
});

test('Regression suite for DEF-01 through DEF-09 security, workflow, validation, and RBAC fixes', async () => {
  const repo = createFixtureRepo();
  setRepositoryForTesting(repo);
  const app = createApiApp({ disableRateLimit: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    async function api(route: string, opts: RequestInit = {}, session?: TestSession) {
      const headers = new Headers(opts.headers);
      headers.set('X-Requested-With', 'XMLHttpRequest');
      if (!headers.has('Content-Type') && opts.body) {
        headers.set('Content-Type', 'application/json');
      }
      if (session) {
        if (session.cookieHeader) headers.set('Cookie', session.cookieHeader);
        const method = (opts.method ?? 'GET').toUpperCase();
        if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && session.csrfToken) {
          headers.set('X-CSRF-Token', session.csrfToken);
        }
      }
      const res = await fetch(`${baseUrl}${route}`, { ...opts, headers });
      const data = (await res.json()) as Record<string, any>;
      return { status: res.status, data, session: extractTestSession(res, data) };
    }

    const passwordLogin = async (userId: string) => {
      const target = await repo.withTransaction((tx) => tx.findUserById(userId));
      assert.ok(target);
      const res = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: target.email, password: TEST_FIXTURE_PASSWORD }),
      });
      assert.equal(res.status, 200);
      return res.session;
    };

    const mainToken = await passwordLogin('usr-main-1');
    const sysToken = await passwordLogin('usr-sys-1');
    const mgrToken = await passwordLogin('usr-mgr-1');
    const recToken = await passwordLogin('usr-rec-1');
    const accToken = await passwordLogin('usr-acc-1');

    // DEF-01: Blocked Super Admin mutations & unauthorized ADMIN creation persist in audit logs
    const blockPatchMain = await api(
      '/api/admin/users/usr-main-1',
      { method: 'PATCH', body: JSON.stringify({ status: 'Inactive', role: 'EMPLOYEE', permissions: ['dashboard.view'] }) },
      sysToken,
    );
    assert.equal(blockPatchMain.status, 403);

    const blockDeleteMain = await api('/api/admin/users/usr-main-1', { method: 'DELETE' }, sysToken);
    assert.equal(blockDeleteMain.status, 403);

    const blockResetMain = await api(
      '/api/admin/users/usr-main-1/reset-password',
      { method: 'POST', body: JSON.stringify({ newPassword: 'AttemptReset#99' }) },
      sysToken,
    );
    assert.equal(blockResetMain.status, 403);

    const blockCreateSys = await api(
      '/api/admin/users',
      {
        method: 'POST',
        body: JSON.stringify({
          name: 'Rogue Admin',
          email: 'rogue@lidheartcenter.com',
          phone: '01799000123',
          role: 'ADMIN',
          password: 'RoguePassword#1',
        }),
      },
      sysToken,
    );
    assert.equal(blockCreateSys.status, 403);

    const usersAfterGuards = await api('/api/admin/users', {}, mainToken);
    const mainUser = usersAfterGuards.data.users.find((u: any) => u.id === 'usr-main-1');
    assert.equal(mainUser.status, 'Active');
    assert.equal(mainUser.role, 'SUPER_ADMIN');
    assert.ok(mainUser.permissions.includes('settings.manage'));
    assert.equal(mainUser.permissions.includes('demo.reset'), false);

    const failureLogs = await api('/api/audit-logs?result=FAILURE', {}, mainToken);
    assert.equal(failureLogs.status, 200);
    const mainGuardEvents = failureLogs.data.logs.filter(
      (l: any) => l.action === 'MAIN_ADMIN_PROTECTION_BLOCKED' && l.recordId === 'usr-main-1',
    );
    assert.ok(mainGuardEvents.length >= 3, 'Expected all 3 Super Admin block attempts persisted in failure audit logs');
    assert.ok(
      failureLogs.data.logs.some(
        (l: any) => l.action === 'ACCESS_DENIED' && l.recordId === 'new_admin',
      ),
      'Expected unauthorized ADMIN creation block persisted in failure audit logs',
    );

    // DEF-02: Discontinued EECP treatment blocks both POST and PATCH on sessions
    const discStatus = await api(
      '/api/eecp/treatments/trt-5/status',
      { method: 'PATCH', body: JSON.stringify({ status: 'Discontinued' }) },
      mainToken,
    );
    assert.equal(discStatus.status, 200);

    const eecpSnapshot = await api('/api/eecp', {}, mainToken);
    const trt5ScheduledSes = eecpSnapshot.data.sessions.find(
      (s: any) => s.treatmentId === 'trt-5' && s.status !== 'Completed',
    );
    assert.ok(trt5ScheduledSes);

    const patchDiscSes = await api(
      `/api/eecp/sessions/${trt5ScheduledSes.id}`,
      { method: 'PATCH', body: JSON.stringify({ status: 'Completed', preBp: '125/80', postBp: '118/76', dsRatio: '1.22' }) },
      mainToken,
    );
    assert.equal(patchDiscSes.status, 409);
    assert.match(patchDiscSes.data.error, /Discontinued/);

    const postDiscSes = await api(
      '/api/eecp/sessions',
      {
        method: 'POST',
        body: JSON.stringify({
          treatmentId: 'trt-5',
          sessionNumber: 12,
          sessionDate: getDhakaDateIso(0),
          startTime: '12:00',
          endTime: '13:00',
          machineId: 'mch-2',
          status: 'Completed',
        }),
      },
      mainToken,
    );
    assert.equal(postDiscSes.status, 409);
    assert.match(postDiscSes.data.error, /Discontinued/);

    // DEF-04: Rejected expense can be edited & resubmitted back to Pending Approval, then approved
    const rejExp = await api(
      '/api/expenses/exp-4/reject',
      { method: 'POST', body: JSON.stringify({ reason: 'Missing supplier invoice reference' }) },
      accToken,
    );
    assert.equal(rejExp.status, 200);
    assert.equal(rejExp.data.expense.status, 'Rejected');

    const resubmitExp = await api(
      '/api/expenses/exp-4',
      {
        method: 'PATCH',
        body: JSON.stringify({ reference: 'CSM-7741-INV', amountBdt: 6200 }),
      },
      mgrToken,
    );
    assert.equal(resubmitExp.status, 200);
    assert.equal(resubmitExp.data.expense.status, 'Pending Approval');
    assert.equal(resubmitExp.data.expense.rejectionReason, '');

    const approveResubmitted = await api('/api/expenses/exp-4/approve', { method: 'POST' }, accToken);
    assert.equal(approveResubmitted.status, 200);
    assert.equal(approveResubmitted.data.expense.status, 'Approved');

    // DEF-05: Normalized BD phone duplicate check on Patient PATCH & Seminar registrations
    const dupPhonePatch = await api(
      '/api/patients/pat-1',
      { method: 'PATCH', body: JSON.stringify({ phone: '+8801819880102' }) }, // matches pat-2 01819880102
      mainToken,
    );
    assert.equal(dupPhonePatch.status, 409);
    assert.match(dupPhonePatch.data.error, /already uses phone/);

    const ownPhonePatch = await api(
      '/api/patients/pat-1',
      { method: 'PATCH', body: JSON.stringify({ phone: '+8801711880101', assignedDoctorId: 'stf-2' }) },
      mainToken,
    );
    assert.equal(ownPhonePatch.status, 200);
    assert.equal(ownPhonePatch.data.patient.phone, '01711880101');
    assert.equal(ownPhonePatch.data.patient.assignedDoctorId, 'stf-2');

    // DEF-06: Receptionist cannot bypass cash verification with confirmCashImmediately; Accountant can
    const today = getDhakaDateIso(0);
    const recCashPay = await api(
      '/api/payments',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-4',
          treatmentId: 'trt-5',
          paymentDatetime: `${today}T13:00`,
          amountBdt: 4000,
          paymentMethod: 'Cash',
          confirmCashImmediately: true,
          remarks: 'Receptionist cash test',
        }),
      },
      recToken,
    );
    assert.equal(recCashPay.status, 201);
    assert.equal(recCashPay.data.payment.verificationStatus, 'Pending Verification');

    const accCashPay = await api(
      '/api/payments',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-4',
          treatmentId: 'trt-5',
          paymentDatetime: `${today}T13:05`,
          amountBdt: 4000,
          paymentMethod: 'Cash',
          confirmCashImmediately: true,
          remarks: 'Accountant verified cash',
        }),
      },
      accToken,
    );
    assert.equal(accCashPay.status, 201);
    assert.equal(accCashPay.data.payment.verificationStatus, 'Verified');

    // DEF-07: CLINIC_MANAGER POST /api/admin/staff strips salaryPaisa from response
    const mgrStaffCreate = await api(
      '/api/admin/staff',
      {
        method: 'POST',
        body: JSON.stringify({
          name: 'Ariful Islam',
          phone: '01799112233',
          email: '',
          department: 'Front Desk',
          designation: 'Desk Officer',
          joiningDate: today,
          employmentStatus: 'Active',
          salaryBdt: 25000,
        }),
      },
      mgrToken,
    );
    assert.equal(mgrStaffCreate.status, 201);
    assert.equal(mgrStaffCreate.data.staff.salaryPaisa, undefined);

    // DEF-08: Session revocation on user deactivation and password change
    const createTempUser = await api(
      '/api/admin/users',
      {
        method: 'POST',
        body: JSON.stringify({
          name: 'Temp Operator',
          email: 'tempop@lidheartcenter.com',
          phone: '01799223344',
          role: 'EMPLOYEE',
          permissions: ['dashboard.view', 'patients.view', 'eecp.view', 'eecp.record_session'],
          password: 'TempPassword#1',
        }),
      },
      mainToken,
    );
    assert.equal(createTempUser.status, 201);
    const tempUserId = createTempUser.data.user.id as string;

    const tempLogin1 = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'tempop@lidheartcenter.com', password: 'TempPassword#1' }),
    });
    assert.equal(tempLogin1.status, 200);
    const tempToken1 = tempLogin1.session;

    // Change password -> revokes prior token tempToken1
    const chgPw = await api(
      '/api/auth/change-password',
      {
        method: 'POST',
        body: JSON.stringify({ currentPassword: 'TempPassword#1', newPassword: 'TempPassword#2' }),
      },
      tempToken1,
    );
    assert.equal(chgPw.status, 200);
    const meAfterPw = await api('/api/auth/me', {}, tempToken1);
    assert.equal(meAfterPw.status, 401);

    // Login again with new password, then deactivate user -> revokes tempToken2
    const tempLogin2 = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'tempop@lidheartcenter.com', password: 'TempPassword#2' }),
    });
    assert.equal(tempLogin2.status, 200);
    const tempToken2 = tempLogin2.session;

    const deactivateTemp = await api(`/api/admin/users/${tempUserId}`, { method: 'DELETE' }, mainToken);
    assert.equal(deactivateTemp.status, 200);
    const meAfterDeactivate = await api('/api/auth/me', {}, tempToken2);
    assert.equal(meAfterDeactivate.status, 401);

    // DEF-09: Seminar unconverted attendee demographic update, unused vs referenced provider delete, settings RBAC, audit date filter
    const updateUnconvertedLead = await api(
      '/api/seminars/registrations/reg-3',
      {
        method: 'PATCH',
        body: JSON.stringify({
          fullName: 'Rafiqul Alam Updated',
          areaThana: 'Nasirabad',
          activityNote: 'Verified corrected area during call',
        }),
      },
      recToken,
    );
    assert.equal(updateUnconvertedLead.status, 200);
    assert.equal(updateUnconvertedLead.data.registration.fullName, 'Rafiqul Alam Updated');

    const blockConvertedLeadEdit = await api(
      '/api/seminars/registrations/reg-1',
      { method: 'PATCH', body: JSON.stringify({ fullName: 'Blocked Change' }) },
      recToken,
    );
    assert.equal(blockConvertedLeadEdit.status, 400);

    // Unused providers (bnk-3, mfs-4) delete -> 200; referenced providers (bnk-1, mfs-1) delete -> 409
    const delUnusedBank = await api('/api/providers/banks/bnk-3', { method: 'DELETE' }, mainToken);
    assert.equal(delUnusedBank.status, 200);
    const delUsedBank = await api('/api/providers/banks/bnk-1', { method: 'DELETE' }, mainToken);
    assert.equal(delUsedBank.status, 409);

    const delUnusedMfs = await api('/api/providers/mfs/mfs-4', { method: 'DELETE' }, mainToken);
    assert.equal(delUnusedMfs.status, 200);
    const delUsedMfs = await api('/api/providers/mfs/mfs-1', { method: 'DELETE' }, mainToken);
    assert.equal(delUsedMfs.status, 409);

    // GET /api/settings RBAC logs denial
    const recSettingsDenied = await api('/api/settings', {}, recToken);
    assert.equal(recSettingsDenied.status, 403);

    // Audit date filter from..to
    const datedAudit = await api(`/api/audit-logs?from=${today}&to=${today}`, {}, mainToken);
    assert.equal(datedAudit.status, 200);
    assert.ok(datedAudit.data.logs.every((l: any) => l.timestamp.slice(0, 10) === today));
    assert.ok(
      datedAudit.data.logs.some((l: any) => l.action === 'ACCESS_DENIED' && l.module === 'Settings'),
    );
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
    setRepositoryForTesting(null);
  }
});

test('Phase 1 MemoryPreviewRepository manages Cabins, Doctors, ExpenseCategories, Detox, DietCards, and v1->v2 upcasting', async () => {
  const repo = createFixtureRepo();

  await repo.withTransaction(async (tx) => {
    const cabins = await tx.listCabins();
    const doctors = await tx.listDoctors();
    const categories = await tx.listExpenseCategories();
    const enrollments = await tx.listServiceEnrollments();
    const treatments = await tx.listTreatments();

    assert.ok(cabins.length >= 3);
    assert.ok(doctors.length >= 1);
    assert.ok(categories.length >= 9);
    // All existing 35-session historical treatments stay preserved with protocolVersion = 1 and mirrored into serviceEnrollments
    assert.ok(treatments.every((t) => t.totalSessionsTarget === 35 && t.protocolVersion === 1));
    assert.ok(enrollments.some((e) => e.serviceType === 'EECP' && e.targetSessions === 35 && e.protocolVersion === 1));

    // ExpenseCategory delete protection blocks removing referenced category
    await assert.rejects(
      async () => tx.deleteExpenseCategory('cat-rent-utilities'),
      /Cannot delete expense category/,
    );

    // Unused expense category can be created and deleted cleanly
    await tx.insertExpenseCategory({
      id: 'cat-temp-test',
      code: 'CAT-999',
      name: 'Temporary Calibration Test',
      description: 'Test category',
      isSystem: false,
      status: 'Active',
      createdBy: 'Test Suite',
      createdAt: '2026-12-13T00:00:00Z',
      updatedAt: '2026-12-13T00:00:00Z',
    });
    await tx.deleteExpenseCategory('cat-temp-test');

    // Create Detox enrollment + session, and DietCard + unique DietDailyLog
    await tx.insertServiceEnrollment({
      id: 'enr-detox-1',
      enrollmentCode: 'ENR-DET-001',
      patientId: 'pat-1',
      serviceType: 'DETOX',
      legacyTreatmentId: null,
      assignedDoctorId: doctors[0].id,
      legacyDoctorStaffId: doctors[0].legacyStaffId,
      packageFeePaisa: bdtToPaisa(30000),
      discountPaisa: 0,
      netPackagePaisa: bdtToPaisa(30000),
      startDate: '2026-12-13',
      expectedCompletionDate: '2027-01-12',
      paymentDeadlineDate: '2027-01-27',
      originalPaymentDeadlineDate: '2027-01-27',
      paymentDeadlineExtendedAt: null,
      paymentDeadlineExtensionReason: '',
      paymentDeadlineExtendedBy: null,
      targetSessions: 22,
      completedSessionsCount: 0,
      protocolVersion: 2,
      status: 'Active',
      notes: '22-session detox plan',
      completedAt: null,
      createdAt: '2026-12-13T00:00:00Z',
      updatedAt: '2026-12-13T00:00:00Z',
    });

    await tx.insertDetoxSession({
      id: 'dtx-1',
      sessionCode: 'DTX-001',
      enrollmentId: 'enr-detox-1',
      patientId: 'pat-1',
      sessionNumber: 1,
      sessionDate: '2026-12-13',
      startTime: '11:00',
      endTime: '11:45',
      cabinId: cabins[0].id,
      doctorId: doctors[0].id,
      staffId: null,
      detoxRegimen: 'Standard Cardiac Detox IV Protocol',
      vitalsNotes: 'BP 122/78',
      notes: '',
      status: 'Completed',
      appointmentId: null,
      createdAt: '2026-12-13T00:00:00Z',
      updatedAt: '2026-12-13T00:00:00Z',
    });
    assert.equal((await tx.listDetoxSessions('enr-detox-1')).length, 1);

    await tx.insertServiceEnrollment({
      id: 'enr-diet-1',
      enrollmentCode: 'ENR-DIET-001',
      patientId: 'pat-1',
      serviceType: 'DIET_CARD',
      legacyTreatmentId: null,
      assignedDoctorId: doctors[0].id,
      legacyDoctorStaffId: doctors[0].legacyStaffId,
      packageFeePaisa: bdtToPaisa(5000),
      discountPaisa: 0,
      netPackagePaisa: bdtToPaisa(5000),
      startDate: '2026-12-13',
      expectedCompletionDate: '2027-01-12',
      paymentDeadlineDate: '2027-01-27',
      originalPaymentDeadlineDate: '2027-01-27',
      paymentDeadlineExtendedAt: null,
      paymentDeadlineExtensionReason: '',
      paymentDeadlineExtendedBy: null,
      targetSessions: null,
      completedSessionsCount: 0,
      protocolVersion: 2,
      status: 'Active',
      notes: 'Cardiac low-sodium diet card',
      completedAt: null,
      createdAt: '2026-12-13T00:00:00Z',
      updatedAt: '2026-12-13T00:00:00Z',
    });

    await tx.insertDietCard({
      id: 'diet-1',
      cardCode: 'DIET-001',
      enrollmentId: 'enr-diet-1',
      patientId: 'pat-1',
      assignedDoctorId: doctors[0].id,
      title: 'Low-Sodium Cardiac Care Plan',
      startDate: '2026-12-13',
      reviewDate: '2026-12-27',
      endDate: null,
      mealPlan: { breakfast: 'Oats & green tea' },
      dietaryRestrictions: 'No added salt, no trans fat',
      clinicalGoals: 'Maintain BP < 125/80',
      status: 'Active',
      notes: '',
      createdAt: '2026-12-13T00:00:00Z',
      updatedAt: '2026-12-13T00:00:00Z',
    });

    await tx.insertDietDailyLog({
      id: 'dlog-1',
      dietCardId: 'diet-1',
      enrollmentId: 'enr-diet-1',
      patientId: 'pat-1',
      logDate: '2026-12-13',
      adherenceStatus: 'Followed',
      mealsSummary: { breakfast: true, lunch: true },
      weightKgTenths: 715,
      bpReading: '122/78',
      symptomsNotes: 'None',
      notes: '',
      recordedById: 'usr-rec-1',
      recordedByName: 'Sadia Afrin',
      createdAt: '2026-12-13T00:00:00Z',
      updatedAt: '2026-12-13T00:00:00Z',
    });

    await assert.rejects(
      async () =>
        tx.insertDietDailyLog({
          id: 'dlog-dup',
          dietCardId: 'diet-1',
          enrollmentId: 'enr-diet-1',
          patientId: 'pat-1',
          logDate: '2026-12-13',
          adherenceStatus: 'Partial',
          mealsSummary: {},
          weightKgTenths: null,
          bpReading: '',
          symptomsNotes: '',
          notes: '',
          recordedById: 'usr-rec-1',
          recordedByName: 'Sadia Afrin',
          createdAt: '2026-12-13T00:00:00Z',
          updatedAt: '2026-12-13T00:00:00Z',
        }),
      /already exists/,
    );
  });

  // Verify v1 backup snapshot checksum & upcast restore in MemoryPreviewRepository
  const base = buildDemoDataset();
  const v1Raw = {
    settings: { ...base.settings, maxSessionsPerPackage: 35 as const },
    mainAdminClaimed: base.mainAdminClaimed,
    users: base.users.map((u) => ({ ...u, role: u.legacyRole ?? u.role })),
    staff: base.staff,
    machines: base.machines,
    seminars: base.seminars,
    seminarRegistrations: base.seminarRegistrations,
    leadActivities: base.leadActivities,
    patients: base.patients,
    treatments: base.treatments,
    sessions: base.sessions,
    appointments: base.appointments,
    bankProviders: base.bankProviders,
    mfsProviders: base.mfsProviders,
    payments: base.payments,
    installments: base.installments,
    refunds: base.refunds,
    expenses: base.expenses,
    auditLogs: base.auditLogs,
    backups: [],
  };
  const v1Checksum = computeSha256(v1Raw);
  const upcasted = upcastBackupSnapshot(v1Raw);
  assert.equal(upcasted.schemaVersion, 2);
  assert.ok(upcasted.cabins.length >= 3);
  assert.ok(upcasted.doctors.length >= 1);
  assert.equal(upcasted.treatments[0].totalSessionsTarget, 35);
  assert.equal(toCanonicalRole(upcasted.users.find((u) => u.isMainAdmin)!.role), 'SUPER_ADMIN');

  await repo.withTransaction(async (tx) => {
    await tx.insertBackup(
      {
        id: 'bkp-v1-mem',
        backupCode: 'BKP-V1-001',
        createdAt: '2026-12-13T00:00:00Z',
        createdById: 'usr-main-1',
        createdByName: 'Dr. Mahmudul Hasan',
        environmentMode: 'demo',
        scope: 'Full Snapshot',
        recordCounts: { patients: v1Raw.patients.length },
        checksumSha256: v1Checksum,
        status: 'Verified',
        notes: 'Legacy v1 pre-expansion backup',
      },
      v1Raw as unknown as typeof base,
    );
  });

  await repo.restoreBackupSnapshot(v1Raw as unknown as typeof base, 'bkp-v1-mem');
  await repo.withTransaction(async (tx) => {
    const restoredCategories = await tx.listExpenseCategories();
    const restoredEnrollments = await tx.listServiceEnrollments();
    assert.ok(restoredCategories.length >= 9);
    assert.equal(restoredEnrollments.length, base.treatments.length);
  });
});

test('Phase 2 HTTP API enforces 4-role RBAC boundaries, SUPER_ADMIN governance, and EECP v2 36-session 20m/40m/60m protocol', async () => {
  const repo = createFixtureRepo();
  setRepositoryForTesting(repo);
  const app = createApiApp({ disableRateLimit: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    async function api(route: string, opts: RequestInit = {}, session?: TestSession) {
      const headers = new Headers(opts.headers);
      headers.set('X-Requested-With', 'XMLHttpRequest');
      if (!headers.has('Content-Type') && opts.body) {
        headers.set('Content-Type', 'application/json');
      }
      if (session) {
        if (session.cookieHeader) headers.set('Cookie', session.cookieHeader);
        const method = (opts.method ?? 'GET').toUpperCase();
        if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && session.csrfToken) {
          headers.set('X-CSRF-Token', session.csrfToken);
        }
      }
      const res = await fetch(`${baseUrl}${route}`, { ...opts, headers });
      const data = (await res.json()) as Record<string, any>;
      return { status: res.status, data, session: extractTestSession(res, data) };
    }

    // 1. Bootstrap status omits demo accounts completely
    const boot = await api('/api/auth/bootstrap-status');
    assert.equal(boot.status, 200);
    assert.equal('demoAccounts' in boot.data, false);

    const passwordLogin = async (userId: string) => {
      const target = await repo.withTransaction((tx) => tx.findUserById(userId));
      assert.ok(target);
      const res = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: target.email, password: TEST_FIXTURE_PASSWORD }),
      });
      assert.equal(res.status, 200);
      return res.session;
    };

    const superToken = await passwordLogin('usr-main-1');
    const adminToken = await passwordLogin('usr-sys-1');
    const mgrToken = await passwordLogin('usr-mgr-1');
    const recToken = await passwordLogin('usr-rec-1');
    const accToken = await passwordLogin('usr-acc-1');
    const opToken = await passwordLogin('usr-op-1');

    // 2. Owner-only governance blocks ADMIN while permitting SUPER_ADMIN
    const adminResetAdmin = await api(
      '/api/admin/users/usr-sys-1/reset-password',
      { method: 'POST', body: JSON.stringify({ newPassword: 'ChangedBySelf#9' }) },
      adminToken,
    );
    assert.equal(adminResetAdmin.status, 403);

    const adminGrantOwnerPerm = await api(
      '/api/admin/users/usr-rec-1',
      { method: 'PATCH', body: JSON.stringify({ permissions: ['patients.view', 'doctors.manage'] }) },
      adminToken,
    );
    assert.equal(adminGrantOwnerPerm.status, 403);

    const adminToggleMachine = await api(
      '/api/eecp/machines/mch-1',
      { method: 'PATCH', body: JSON.stringify({ status: 'Maintenance' }) },
      adminToken,
    );
    assert.equal(adminToggleMachine.status, 403);

    const curSettingsRes = await api('/api/settings', {}, adminToken);
    assert.equal(curSettingsRes.status, 200);
    const s = curSettingsRes.data.settings;
    const baseSettingsPayload = {
      clinicName: s.clinicName,
      address: s.address,
      phone: s.phone,
      email: s.email,
      operatingHoursStart: s.operatingHoursStart,
      operatingHoursEnd: s.operatingHoursEnd,
      appointmentDurationMinutes: s.appointmentDurationMinutes,
      patientIdPrefix: s.patientIdPrefix,
      receiptPrefix: s.receiptPrefix,
      defaultPackageFeeBdt: Math.round(s.defaultPackageFeePaisa / 100),
      sessionTimeoutMinutes: s.sessionTimeoutMinutes,
      enforceDuplicateTrxIdCheck: s.enforceDuplicateTrxIdCheck,
      requireFollowUpReminderAlerts: s.requireFollowUpReminderAlerts,
      backupRetentionDays: s.backupRetentionDays,
    };

    const adminChangePricing = await api(
      '/api/settings',
      { method: 'PUT', body: JSON.stringify({ ...baseSettingsPayload, defaultPackageFeeBdt: 85000 }) },
      adminToken,
    );
    assert.equal(adminChangePricing.status, 403);

    const adminChangeOpSettings = await api(
      '/api/settings',
      { method: 'PUT', body: JSON.stringify({ ...baseSettingsPayload, phone: '+880 1711-009988' }) },
      adminToken,
    );
    assert.equal(adminChangeOpSettings.status, 200);

    const superChangePricing = await api(
      '/api/settings',
      { method: 'PUT', body: JSON.stringify({ ...baseSettingsPayload, defaultPackageFeeBdt: 75000 }) },
      superToken,
    );
    assert.equal(superChangePricing.status, 200);

    const superToggleMachine = await api(
      '/api/eecp/machines/mch-1',
      { method: 'PATCH', body: JSON.stringify({ status: 'Maintenance' }) },
      superToken,
    );
    assert.equal(superToggleMachine.status, 200);
    await api(
      '/api/eecp/machines/mch-1',
      { method: 'PATCH', body: JSON.stringify({ status: 'Available' }) },
      superToken,
    );

    const superCreateAdmin = await api(
      '/api/admin/users',
      {
        method: 'POST',
        body: JSON.stringify({
          name: 'Second Admin',
          email: 'admin2@lidheartcenter.com',
          phone: '01799000999',
          role: 'ADMIN',
          password: 'SecondAdmin#2026',
        }),
      },
      superToken,
    );
    assert.equal(superCreateAdmin.status, 201);
    assert.equal(superCreateAdmin.data.user.role, 'ADMIN');

    // 3. Employee boundary checks (Operator cannot correct Completed session; Receptionist cannot verify or view salary)
    const eecpSnap = await api('/api/eecp', {}, superToken);
    const completedSes = eecpSnap.data.sessions.find((s: any) => s.status === 'Completed');
    assert.ok(completedSes);
    const opCorrectCompleted = await api(
      `/api/eecp/sessions/${completedSes.id}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ dsRatio: '1.30', correctionReason: 'Attempt operator edit' }),
      },
      opToken,
    );
    assert.equal(opCorrectCompleted.status, 403);

    const recPayVerify = await api('/api/payments/pay-6/verify', { method: 'POST' }, recToken);
    assert.equal(recPayVerify.status, 403);
    const accPayVerify = await api('/api/payments/pay-6/verify', { method: 'POST' }, accToken);
    assert.equal(accPayVerify.status, 200);

    // 4. EECP v2 36-session package creation (+45d payment deadline) & progressive 20m/40m/60m session endTime calculation
    const startDate = getDhakaDateIso(0);
    const newTrtRes = await api(
      '/api/eecp/treatments',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-1',
          packageFeeBdt: 75000,
          discountBdt: 5000,
          startDate,
          expectedCompletionDate: getDhakaDateIso(45),
          assignedDoctorId: 'stf-2',
        }),
      },
      mgrToken,
    );
    assert.equal(newTrtRes.status, 201);
    const v2Trt = newTrtRes.data.treatment;
    assert.equal(v2Trt.protocolVersion, 2);
    assert.equal(v2Trt.totalSessionsTarget, 36);
    assert.equal(v2Trt.paymentDeadlineDate, getDhakaDateIso(45));

    const ses1Res = await api(
      '/api/eecp/sessions',
      {
        method: 'POST',
        body: JSON.stringify({
          treatmentId: v2Trt.id,
          sessionNumber: 1,
          sessionDate: startDate,
          startTime: '09:00',
          endTime: '10:00', // server overrides to 09:20 for Session #1 in v2
          machineId: 'mch-1',
          status: 'Completed',
        }),
      },
      opToken,
    );
    assert.equal(ses1Res.status, 201);
    assert.equal(ses1Res.data.session.endTime, '09:20');

    const ses2Res = await api(
      '/api/eecp/sessions',
      {
        method: 'POST',
        body: JSON.stringify({
          treatmentId: v2Trt.id,
          sessionNumber: 2,
          sessionDate: startDate,
          startTime: '10:00',
          endTime: '11:00', // server overrides to 10:40 for Session #2 in v2
          machineId: 'mch-1',
          status: 'Completed',
        }),
      },
      opToken,
    );
    assert.equal(ses2Res.status, 201);
    assert.equal(ses2Res.data.session.endTime, '10:40');

    const ses3Res = await api(
      '/api/eecp/sessions',
      {
        method: 'POST',
        body: JSON.stringify({
          treatmentId: v2Trt.id,
          sessionNumber: 3,
          sessionDate: startDate,
          startTime: '11:00',
          endTime: '11:30', // server overrides to 12:00 for Session #3 in v2
          machineId: 'mch-1',
          status: 'Completed',
        }),
      },
      opToken,
    );
    assert.equal(ses3Res.status, 201);
    assert.equal(ses3Res.data.session.endTime, '12:00');
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
    setRepositoryForTesting(null);
  }
});

test('Phase 3 HTTP API workflows: Detox, Diet Card, Doctors, Cabins, Machines, Expense Categories, Consultations, Multi-Service Billing & Reporting', async () => {
  const repo = createFixtureRepo();
  setRepositoryForTesting(repo);
  const app = createApiApp({ disableRateLimit: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    async function api(route: string, opts: RequestInit = {}, session?: TestSession) {
      const headers = new Headers(opts.headers);
      headers.set('X-Requested-With', 'XMLHttpRequest');
      if (!headers.has('Content-Type') && opts.body) {
        headers.set('Content-Type', 'application/json');
      }
      if (session) {
        if (session.cookieHeader) headers.set('Cookie', session.cookieHeader);
        const method = (opts.method ?? 'GET').toUpperCase();
        if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && session.csrfToken) {
          headers.set('X-CSRF-Token', session.csrfToken);
        }
      }
      const res = await fetch(`${baseUrl}${route}`, { ...opts, headers });
      const data = (await res.json()) as Record<string, any>;
      return { status: res.status, data, session: extractTestSession(res, data) };
    }

    const passwordLogin = async (userId: string) => {
      const target = await repo.withTransaction((tx) => tx.findUserById(userId));
      assert.ok(target);
      const res = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: target.email, password: TEST_FIXTURE_PASSWORD }),
      });
      assert.equal(res.status, 200);
      return res.session;
    };

    const superToken = await passwordLogin('usr-main-1'); // SUPER_ADMIN
    const adminToken = await passwordLogin('usr-sys-1');  // ADMIN
    const mgrToken = await passwordLogin('usr-mgr-1');    // MANAGER
    const recToken = await passwordLogin('usr-rec-1');    // EMPLOYEE (RECEPTIONIST)
    const accToken = await passwordLogin('usr-acc-1');    // EMPLOYEE (ACCOUNTANT)
    const opToken = await passwordLogin('usr-op-1');      // EMPLOYEE (OPERATOR)
    const today = getDhakaDateIso(0);

    // 1. Master Catalog RBAC boundaries (ADMIN blocked 403 from Doctors, Cabins, Machines, Expense Categories)
    const adminCreateDoc = await api(
      '/api/doctors',
      {
        method: 'POST',
        body: JSON.stringify({
          name: 'Dr. Blocked Admin',
          phone: '01799880011',
          specialization: 'Cardiology',
          consultationFeeBdt: 1500,
          renewalFeeBdt: 1000,
        }),
      },
      adminToken,
    );
    assert.equal(adminCreateDoc.status, 403);

    const adminUpdateDocFee = await api(
      '/api/doctors/doc-stf-2',
      { method: 'PATCH', body: JSON.stringify({ renewalFeeBdt: 900 }) },
      adminToken,
    );
    assert.equal(adminUpdateDocFee.status, 403);

    const adminCreateCabin = await api(
      '/api/cabins',
      {
        method: 'POST',
        body: JSON.stringify({ cabinNumber: 'CAB-ADM-9', cabinName: 'Blocked Cabin', cabinType: 'Detox' }),
      },
      adminToken,
    );
    assert.equal(adminCreateCabin.status, 403);

    const adminCreateMachine = await api(
      '/api/eecp/machines',
      {
        method: 'POST',
        body: JSON.stringify({ code: 'EECP-99', name: 'Blocked Machine', room: 'Room 299' }),
      },
      adminToken,
    );
    assert.equal(adminCreateMachine.status, 403);

    const adminCreateExpCat = await api(
      '/api/expense-categories',
      {
        method: 'POST',
        body: JSON.stringify({ name: 'Blocked Cat', description: 'Should fail' }),
      },
      adminToken,
    );
    assert.equal(adminCreateExpCat.status, 403);

    // 2. Cabins CRUD & referenced-deactivation safety (SUPER_ADMIN only)
    const consultCabinRes = await api(
      '/api/cabins',
      {
        method: 'POST',
        body: JSON.stringify({
          cabinNumber: 'CAB-C10',
          cabinName: 'Consultation Suite 10',
          cabinType: 'Consultation',
          status: 'Available',
        }),
      },
      superToken,
    );
    assert.equal(consultCabinRes.status, 201);
    const consultCabinId = consultCabinRes.data.cabin.id as string;

    const detoxCabinRes = await api(
      '/api/cabins',
      {
        method: 'POST',
        body: JSON.stringify({
          cabinNumber: 'CAB-D10',
          cabinName: 'Detox Suite 10',
          cabinType: 'Detox',
          status: 'Available',
        }),
      },
      superToken,
    );
    assert.equal(detoxCabinRes.status, 201);
    const detoxCabinId = detoxCabinRes.data.cabin.id as string;

    // Duplicate cabin number rejected with 409
    const dupCabin = await api(
      '/api/cabins',
      {
        method: 'POST',
        body: JSON.stringify({
          cabinNumber: 'CAB-C10',
          cabinName: 'Duplicate Suite',
          cabinType: 'Consultation',
        }),
      },
      superToken,
    );
    assert.equal(dupCabin.status, 409);

    // Unused cabin hard-deleted; referenced cabin safely deactivated to Inactive
    const tempCabin = await api(
      '/api/cabins',
      {
        method: 'POST',
        body: JSON.stringify({ cabinNumber: 'CAB-TMP1', cabinName: 'Temp Cabin', cabinType: 'General' }),
      },
      superToken,
    );
    assert.equal(tempCabin.status, 201);
    const delUnusedCabin = await api(`/api/cabins/${tempCabin.data.cabin.id}`, { method: 'DELETE' }, superToken);
    assert.equal(delUnusedCabin.status, 200);
    assert.equal(delUnusedCabin.data.deleted, true);

    const delUsedCabin = await api('/api/cabins/cab-mch-1', { method: 'DELETE' }, superToken);
    assert.equal(delUsedCabin.status, 200);
    assert.equal(delUsedCabin.data.deactivated, true);
    assert.equal(delUsedCabin.data.cabin.status, 'Inactive');
    await api('/api/cabins/cab-mch-1', { method: 'PATCH', body: JSON.stringify({ status: 'Available' }) }, superToken);

    // 3. Doctors CRUD, Fee Update Audit & Historical Snapshot Protection (SUPER_ADMIN only)
    const createDocRes = await api(
      '/api/doctors',
      {
        method: 'POST',
        body: JSON.stringify({
          name: 'Dr. Nusrat Cardiologist',
          phone: '01711887766',
          specialization: 'Preventive Cardiology',
          consultationFeeBdt: 1500,
          renewalFeeBdt: 1200,
          defaultCabinId: consultCabinId,
          status: 'Active',
        }),
      },
      superToken,
    );
    assert.equal(createDocRes.status, 201);
    const testDoctorId = createDocRes.data.doctor.id as string;
    assert.equal(createDocRes.data.doctor.renewalFeePaisa, bdtToPaisa(1200));

    // Unused doctor hard-deletes; referenced doctor safely deactivates
    const tempDoc = await api(
      '/api/doctors',
      {
        method: 'POST',
        body: JSON.stringify({
          name: 'Dr. Temp Unused',
          phone: '01711887755',
          specialization: 'General',
          consultationFeeBdt: 500,
          renewalFeeBdt: 500,
        }),
      },
      superToken,
    );
    assert.equal(tempDoc.status, 201);
    const delTempDoc = await api(`/api/doctors/${tempDoc.data.doctor.id}`, { method: 'DELETE' }, superToken);
    assert.equal(delTempDoc.status, 200);
    assert.equal(delTempDoc.data.deleted, true);

    const inactiveDoc = await api(
      '/api/doctors',
      {
        method: 'POST',
        body: JSON.stringify({
          name: 'Dr. Retired Physician',
          phone: '01711887744',
          specialization: 'Cardiology',
          consultationFeeBdt: 1000,
          renewalFeeBdt: 800,
          status: 'Inactive',
        }),
      },
      superToken,
    );
    assert.equal(inactiveDoc.status, 201);
    const inactiveDoctorId = inactiveDoc.data.doctor.id as string;

    // 4. EECP Machine CRUD & Inactive/Maintenance machine guard
    const createMachineRes = await api(
      '/api/eecp/machines',
      {
        method: 'POST',
        body: JSON.stringify({
          code: 'EECP-09',
          name: 'EECP Suite Test',
          room: 'Therapy Room 209',
          status: 'Available',
        }),
      },
      superToken,
    );
    assert.equal(createMachineRes.status, 201);
    const testMachineId = createMachineRes.data.machine.id as string;

    const dupMachine = await api(
      '/api/eecp/machines',
      { method: 'POST', body: JSON.stringify({ code: 'EECP-09', name: 'Dup Machine', room: 'Room X' }) },
      superToken,
    );
    assert.equal(dupMachine.status, 409);

    // Toggle to Inactive -> blocked on EECP appointment & session
    await api(
      `/api/eecp/machines/${testMachineId}`,
      { method: 'PATCH', body: JSON.stringify({ status: 'Inactive' }) },
      superToken,
    );
    const inactiveMachineApt = await api(
      '/api/appointments',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-7',
          treatmentId: 'trt-2',
          machineId: testMachineId,
          appointmentDate: addCalendarDaysIso(today, 2),
          startTime: '11:00',
          durationMinutes: 60,
          appointmentType: 'EECP Session',
        }),
      },
      recToken,
    );
    assert.equal(inactiveMachineApt.status, 409);

    // Unused testMachineId can be deleted; referenced mch-1 safely deactivates then restores
    const delUnusedMachine = await api(`/api/eecp/machines/${testMachineId}`, { method: 'DELETE' }, superToken);
    assert.equal(delUnusedMachine.status, 200);
    assert.equal(delUnusedMachine.data.deleted, true);

    const delUsedMachine = await api('/api/eecp/machines/mch-1', { method: 'DELETE' }, superToken);
    assert.equal(delUsedMachine.status, 200);
    assert.equal(delUsedMachine.data.deactivated, true);
    assert.equal(delUsedMachine.data.machine.status, 'Inactive');
    await api('/api/eecp/machines/mch-1', { method: 'PATCH', body: JSON.stringify({ status: 'Available' }) }, superToken);

    // 5. Dynamic Expense Categories CRUD + Referenced Delete Protection + Expense Category Validation
    const createExpCat = await api(
      '/api/expense-categories',
      {
        method: 'POST',
        body: JSON.stringify({
          name: 'Cardiac Diagnostics',
          description: 'ECG, Lipid profile, and cardiac screening supplies',
          status: 'Active',
        }),
      },
      superToken,
    );
    assert.equal(createExpCat.status, 201);
    const diagCatId = createExpCat.data.category.id as string;

    const dupExpCat = await api(
      '/api/expense-categories',
      { method: 'POST', body: JSON.stringify({ name: 'cardiac diagnostics', description: 'dup' }) },
      superToken,
    );
    assert.equal(dupExpCat.status, 409);

    // Create Expense referencing Cardiac Diagnostics
    const expInCustomCat = await api(
      '/api/expenses',
      {
        method: 'POST',
        body: JSON.stringify({
          expenseDate: today,
          categoryId: diagCatId,
          description: 'ECG thermal paper rolls',
          amountBdt: 3500,
          paymentMethod: 'Cash',
          paidTo: 'Chattogram Medical Mart',
        }),
      },
      mgrToken,
    );
    assert.equal(expInCustomCat.status, 201);
    assert.equal(expInCustomCat.data.expense.category, 'Cardiac Diagnostics');

    // Referenced category cannot be deleted (409)
    const delUsedCat = await api(`/api/expense-categories/${diagCatId}`, { method: 'DELETE' }, superToken);
    assert.equal(delUsedCat.status, 409);

    // Unused category deletes cleanly; Inactive/unknown category rejected on new expense
    const tempCat = await api(
      '/api/expense-categories',
      { method: 'POST', body: JSON.stringify({ name: 'Temp Unused Category', status: 'Active' }) },
      superToken,
    );
    assert.equal(tempCat.status, 201);
    const delUnusedCat = await api(
      `/api/expense-categories/${tempCat.data.category.id}`,
      { method: 'DELETE' },
      superToken,
    );
    assert.equal(delUnusedCat.status, 200);
    assert.equal(delUnusedCat.data.deleted, true);

    await api(
      `/api/expense-categories/${diagCatId}`,
      { method: 'PATCH', body: JSON.stringify({ status: 'Inactive' }) },
      superToken,
    );
    const expOnInactiveCat = await api(
      '/api/expenses',
      {
        method: 'POST',
        body: JSON.stringify({
          expenseDate: today,
          categoryId: diagCatId,
          description: 'Should be blocked on inactive category',
          amountBdt: 1000,
          paymentMethod: 'Cash',
          paidTo: 'Vendor',
        }),
      },
      mgrToken,
    );
    assert.equal(expOnInactiveCat.status, 409);

    const expUnknownCat = await api(
      '/api/expenses',
      {
        method: 'POST',
        body: JSON.stringify({
          expenseDate: today,
          category: 'Nonexistent Arbitrary Category',
          description: 'Unknown category',
          amountBdt: 500,
          paymentMethod: 'Cash',
          paidTo: 'Vendor',
        }),
      },
      mgrToken,
    );
    assert.equal(expUnknownCat.status, 400);

    // 6. Detox Medicine Enrollment (20-25 valid, 19/26 invalid) & Flexible Session Progress + Correction RBAC
    const detoxInvalidLow = await api(
      '/api/detox',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-7',
          assignedDoctorId: testDoctorId,
          targetSessions: 19,
          packageFeeBdt: 40000,
          startDate: today,
          expectedCompletionDate: addCalendarDaysIso(today, 30),
        }),
      },
      mgrToken,
    );
    assert.equal(detoxInvalidLow.status, 400);

    const detoxInvalidHigh = await api(
      '/api/detox',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-7',
          assignedDoctorId: testDoctorId,
          targetSessions: 26,
          packageFeeBdt: 40000,
          startDate: today,
          expectedCompletionDate: addCalendarDaysIso(today, 30),
        }),
      },
      mgrToken,
    );
    assert.equal(detoxInvalidHigh.status, 400);

    // Receptionist blocked from creating Detox enrollment (403)
    const recDetoxCreate = await api(
      '/api/detox',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-7',
          assignedDoctorId: testDoctorId,
          targetSessions: 20,
          packageFeeBdt: 45000,
          discountBdt: 5000,
          startDate: today,
          expectedCompletionDate: addCalendarDaysIso(today, 30),
        }),
      },
      recToken,
    );
    assert.equal(recDetoxCreate.status, 403);

    const detox20Res = await api(
      '/api/detox',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-7',
          assignedDoctorId: testDoctorId,
          targetSessions: 20,
          packageFeeBdt: 45000,
          discountBdt: 5000,
          startDate: today,
          expectedCompletionDate: addCalendarDaysIso(today, 30),
          notes: '20-session chelation & herbal detox',
        }),
      },
      mgrToken,
    );
    assert.equal(detox20Res.status, 201);
    const detox20 = detox20Res.data.enrollment;
    assert.equal(detox20.serviceType, 'DETOX');
    assert.equal(detox20.targetSessions, 20);
    assert.equal(detox20.netPackagePaisa, bdtToPaisa(40000));
    assert.equal(detox20.paymentDeadlineDate, addCalendarDaysIso(today, 45));

    const detox25Res = await api(
      '/api/detox',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-8',
          assignedDoctorId: testDoctorId,
          targetSessions: 25,
          packageFeeBdt: 50000,
          discountBdt: 0,
          startDate: today,
          expectedCompletionDate: addCalendarDaysIso(today, 35),
        }),
      },
      mgrToken,
    );
    assert.equal(detox25Res.status, 201);
    assert.equal(detox25Res.data.enrollment.targetSessions, 25);

    // Record Detox sessions with flexible duration (35m and 90m)
    const detoxSes1 = await api(
      `/api/detox/${detox20.id}/sessions`,
      {
        method: 'POST',
        body: JSON.stringify({
          sessionNumber: 1,
          sessionDate: today,
          startTime: '09:00',
          durationMinutes: 35,
          cabinId: detoxCabinId,
          doctorId: testDoctorId,
          detoxRegimen: 'EDTA + Vitamin C Infusion',
          status: 'Completed',
        }),
      },
      opToken,
    );
    assert.equal(detoxSes1.status, 201);
    assert.equal(detoxSes1.data.session.endTime, '09:35');
    assert.equal(detoxSes1.data.enrollment.completedSessionsCount, 1);

    const detoxSes2 = await api(
      `/api/detox/${detox20.id}/sessions`,
      {
        method: 'POST',
        body: JSON.stringify({
          sessionNumber: 2,
          sessionDate: today,
          startTime: '10:00',
          endTime: '11:30', // 90 minutes flexible
          cabinId: detoxCabinId,
          doctorId: testDoctorId,
          detoxRegimen: 'Extended Chelation Phase II',
          status: 'Completed',
        }),
      },
      opToken,
    );
    assert.equal(detoxSes2.status, 201);
    assert.equal(detoxSes2.data.enrollment.completedSessionsCount, 2);

    // Duplicate Completed session #1 rejected (409)
    const dupDetoxSes1 = await api(
      `/api/detox/${detox20.id}/sessions`,
      {
        method: 'POST',
        body: JSON.stringify({
          sessionNumber: 1,
          sessionDate: today,
          startTime: '12:00',
          endTime: '12:45',
          status: 'Completed',
        }),
      },
      opToken,
    );
    assert.equal(dupDetoxSes1.status, 409);

    // Operator blocked (403) correcting Completed Detox session; Manager succeeds with correctionReason
    const opCorrectDetox = await api(
      `/api/detox/sessions/${detoxSes1.data.session.id}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ vitalsNotes: 'BP 120/80', correctionReason: 'Operator correction try' }),
      },
      opToken,
    );
    assert.equal(opCorrectDetox.status, 403);

    const mgrCorrectDetox = await api(
      `/api/detox/sessions/${detoxSes1.data.session.id}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ vitalsNotes: 'BP 118/78 verified', correctionReason: 'Doctor verified vitals chart' }),
      },
      mgrToken,
    );
    assert.equal(mgrCorrectDetox.status, 200);
    assert.equal(mgrCorrectDetox.data.session.vitalsNotes, 'BP 118/78 verified');

    // Complete remaining sessions 3..20 -> auto-completes Detox enrollment
    for (let n = 3; n <= 20; n += 1) {
      const r = await api(
        `/api/detox/${detox20.id}/sessions`,
        {
          method: 'POST',
          body: JSON.stringify({
            sessionNumber: n,
            sessionDate: addCalendarDaysIso(today, n),
            startTime: '09:00',
            endTime: '09:45',
            cabinId: detoxCabinId,
            doctorId: testDoctorId,
            status: 'Completed',
          }),
        },
        opToken,
      );
      assert.equal(r.status, 201);
      if (n === 20) {
        assert.equal(r.data.enrollment.completedSessionsCount, 20);
        assert.equal(r.data.enrollment.status, 'Completed');
      }
    }

    // Discontinued enrollment blocks new sessions
    await api(
      `/api/detox/${detox25Res.data.enrollment.id}`,
      { method: 'PATCH', body: JSON.stringify({ status: 'Discontinued' }) },
      mgrToken,
    );
    const discontinuedDetoxSes = await api(
      `/api/detox/${detox25Res.data.enrollment.id}/sessions`,
      {
        method: 'POST',
        body: JSON.stringify({
          sessionNumber: 1,
          sessionDate: today,
          startTime: '14:00',
          endTime: '14:40',
          status: 'Completed',
        }),
      },
      opToken,
    );
    assert.equal(discontinuedDetoxSes.status, 409);

    // 7. Diet Card Creation, Validation, Daily Log Tracking, Duplicate Prevention & Review RBAC
    const dietArchivedPat = await api(
      '/api/diet-cards',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-18', // Archived
          assignedDoctorId: testDoctorId,
          title: 'Archived Patient Plan',
          startDate: today,
          breakfast: 'Oats & egg whites',
        }),
      },
      mgrToken,
    );
    assert.equal(dietArchivedPat.status, 400);

    const dietInactiveDoc = await api(
      '/api/diet-cards',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-7',
          assignedDoctorId: inactiveDoctorId,
          title: 'Inactive Doc Plan',
          startDate: today,
          breakfast: 'Oats & egg whites',
        }),
      },
      mgrToken,
    );
    assert.equal(dietInactiveDoc.status, 400);

    const dietEmptyMealPlan = await api(
      '/api/diet-cards',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-7',
          assignedDoctorId: testDoctorId,
          title: 'Empty Meal Plan',
          startDate: today,
        }),
      },
      mgrToken,
    );
    assert.equal(dietEmptyMealPlan.status, 400);

    const dietStart = addCalendarDaysIso(today, -3);
    const createDietRes = await api(
      '/api/diet-cards',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-7',
          assignedDoctorId: testDoctorId,
          title: 'Low-Sodium Cardiac Recovery Diet',
          startDate: dietStart,
          reviewDate: today,
          breakfast: 'Steamed oats, chia, green tea',
          lunch: 'Brown rice, grilled fish, leafy greens',
          dinner: 'Vegetable soup and grilled chicken',
          dietaryRestrictions: 'No added salt, zero trans fats',
          clinicalGoals: 'Reduce systolic BP < 130 mmHg',
          packageFeeBdt: 3000,
          discountBdt: 500,
        }),
      },
      mgrToken,
    );
    assert.equal(createDietRes.status, 201);
    const dietCard = createDietRes.data.dietCard;
    const dietEnrollment = createDietRes.data.enrollment;
    assert.equal(dietEnrollment.serviceType, 'DIET_CARD');
    assert.equal(dietEnrollment.netPackagePaisa, bdtToPaisa(2500));

    // Daily log creation + clinician review RBAC + duplicate same-date prevention
    const opReviewOnCreateBlocked = await api(
      `/api/diet-cards/${dietCard.id}/logs`,
      {
        method: 'POST',
        body: JSON.stringify({
          logDate: dietStart,
          adherenceStatus: 'Followed',
          reviewStatus: 'Reviewed',
          reviewNotes: 'Unauthorized review',
        }),
      },
      opToken,
    );
    assert.equal(opReviewOnCreateBlocked.status, 403);

    const log1Res = await api(
      `/api/diet-cards/${dietCard.id}/logs`,
      {
        method: 'POST',
        body: JSON.stringify({
          logDate: dietStart,
          adherenceStatus: 'Followed',
          weightKg: 68.5,
          bpReading: '124/78',
          mealsSummary: { breakfast: 'Oats completed', lunch: 'Fish + greens' },
        }),
      },
      opToken,
    );
    assert.equal(log1Res.status, 201);

    const log2Res = await api(
      `/api/diet-cards/${dietCard.id}/logs`,
      {
        method: 'POST',
        body: JSON.stringify({
          logDate: addCalendarDaysIso(today, -1),
          adherenceStatus: 'Partial',
          weightKg: 68.2,
          bpReading: '126/80',
        }),
      },
      opToken,
    );
    assert.equal(log2Res.status, 201);

    const dupDailyLog = await api(
      `/api/diet-cards/${dietCard.id}/logs`,
      {
        method: 'POST',
        body: JSON.stringify({ logDate: dietStart, adherenceStatus: 'Missed' }),
      },
      opToken,
    );
    assert.equal(dupDailyLog.status, 409);

    // Operator blocked from clinician review on PATCH (403); Super Admin succeeds (200)
    const opReviewPatch = await api(
      `/api/diet-cards/logs/${log2Res.data.log.id}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ reviewStatus: 'Needs Adjustment', reviewNotes: 'Sodium tweak' }),
      },
      opToken,
    );
    assert.equal(opReviewPatch.status, 403);

    const superReviewPatch = await api(
      `/api/diet-cards/logs/${log2Res.data.log.id}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ reviewStatus: 'Reviewed', reviewNotes: 'Good trend; keep potassium intake steady.' }),
      },
      superToken,
    );
    assert.equal(superReviewPatch.status, 200);
    assert.equal(superReviewPatch.data.log.reviewStatus, 'Reviewed');

    const logsSummaryRes = await api(`/api/diet-cards/${dietCard.id}/logs?range=weekly`, {}, opToken);
    assert.equal(logsSummaryRes.status, 200);
    assert.equal(logsSummaryRes.data.adherenceSummary.total, 2);
    assert.equal(logsSummaryRes.data.adherenceSummary.followed, 1);
    assert.equal(logsSummaryRes.data.adherenceSummary.partial, 1);
    assert.equal(logsSummaryRes.data.adherenceSummary.adherenceRatePct, 75);

    // 8. Appointments (4 types + nullable machineId + Cabin/Doctor conflicts + 1-month Free Consultation + Renewal Fee + Historical Snapshot + Waiver)
    const futureDay = addCalendarDaysIso(today, 5);
    const eecpMissingMachine = await api(
      '/api/appointments',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-8',
          machineId: null,
          appointmentDate: futureDay,
          startTime: '14:00',
          durationMinutes: 60,
          appointmentType: 'EECP Session',
        }),
      },
      recToken,
    );
    assert.equal(eecpMissingMachine.status, 400);

    // Non-EECP types allow null machineId
    const dietFollowUpApt = await api(
      '/api/appointments',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-7',
          serviceEnrollmentId: dietEnrollment.id,
          machineId: null,
          cabinId: detoxCabinId,
          appointmentDate: futureDay,
          startTime: '15:00',
          durationMinutes: 30,
          appointmentType: 'Diet Card Follow-up',
        }),
      },
      recToken,
    );
    assert.equal(dietFollowUpApt.status, 201);
    assert.equal(dietFollowUpApt.data.appointment.serviceType, 'DIET_CARD');
    assert.equal(dietFollowUpApt.data.appointment.machineId, '');

    // Cabin conflict (same cabin, overlapping time, different patient)
    const cabinConflictApt = await api(
      '/api/appointments',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-9',
          machineId: null,
          cabinId: detoxCabinId,
          appointmentDate: futureDay,
          startTime: '15:15',
          durationMinutes: 30,
          appointmentType: 'Detox Session',
        }),
      },
      recToken,
    );
    assert.equal(cabinConflictApt.status, 409);

    // Consultation #1 on pat-10 -> Free First Month (৳0) -> mark Completed anchors firstConsultationDate
    const consult1Date = addCalendarDaysIso(today, -15);
    const consult1Res = await api(
      '/api/appointments',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-10',
          machineId: null,
          cabinId: consultCabinId,
          doctorRecordId: testDoctorId,
          appointmentDate: consult1Date,
          startTime: '10:00',
          durationMinutes: 30,
          appointmentType: 'Doctor Consultation',
        }),
      },
      recToken,
    );
    assert.equal(consult1Res.status, 201);
    assert.equal(consult1Res.data.appointment.feePolicyApplied, 'Free First Month');
    assert.equal(consult1Res.data.appointment.consultationFeePaisa, 0);

    // Doctor conflict (different cabin, same doctorRecordId, overlapping time)
    const docConflictApt = await api(
      '/api/appointments',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-11',
          machineId: null,
          cabinId: detoxCabinId,
          doctorRecordId: testDoctorId,
          appointmentDate: consult1Date,
          startTime: '10:15',
          durationMinutes: 30,
          appointmentType: 'Doctor Consultation',
        }),
      },
      recToken,
    );
    assert.equal(docConflictApt.status, 409);

    // Mark consultation #1 Completed -> sets pat-10.firstConsultationDate
    const completeConsult1 = await api(
      `/api/appointments/${consult1Res.data.appointment.id}`,
      { method: 'PATCH', body: JSON.stringify({ status: 'Completed' }) },
      recToken,
    );
    assert.equal(completeConsult1.status, 200);

    // Consultation #2 within 1 calendar month -> Free First Month (৳0), and billing ৳0 consultation blocked
    const consult2Date = addCalendarDaysIso(consult1Date, 10);
    const consult2Res = await api(
      '/api/appointments',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-10',
          machineId: null,
          cabinId: consultCabinId,
          doctorRecordId: testDoctorId,
          appointmentDate: consult2Date,
          startTime: '11:00',
          durationMinutes: 30,
          appointmentType: 'Doctor Consultation',
        }),
      },
      recToken,
    );
    assert.equal(consult2Res.status, 201);
    assert.equal(consult2Res.data.appointment.feePolicyApplied, 'Free First Month');
    assert.equal(consult2Res.data.appointment.consultationFeePaisa, 0);

    const payFreeConsult = await api(
      '/api/payments',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-10',
          serviceType: 'CONSULTATION',
          appointmentId: consult2Res.data.appointment.id,
          paymentDatetime: `${today}T11:00`,
          amountBdt: 1200,
          paymentMethod: 'Cash',
        }),
      },
      recToken,
    );
    assert.equal(payFreeConsult.status, 409);
    assert.match(payFreeConsult.data.error, /Free First Month|fee waiver/);

    // Consultation #3 after 1 calendar month -> Renewal Fee ৳1,200 (120000 paisa)
    const consult3Date = addCalendarDaysIso(addCalendarMonthsIso(consult1Date, 1), 3);
    const consult3Res = await api(
      '/api/appointments',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-10',
          machineId: null,
          cabinId: consultCabinId,
          doctorRecordId: testDoctorId,
          appointmentDate: consult3Date,
          startTime: '12:00',
          durationMinutes: 30,
          appointmentType: 'Doctor Consultation',
        }),
      },
      recToken,
    );
    assert.equal(consult3Res.status, 201);
    const consult3Id = consult3Res.data.appointment.id as string;
    assert.equal(consult3Res.data.appointment.feePolicyApplied, 'Renewal Fee');
    assert.equal(consult3Res.data.appointment.consultationFeePaisa, bdtToPaisa(1200));

    // Historical Doctor Fee Snapshot Preservation: SUPER_ADMIN increases doctor renewalFeeBdt -> 1500
    const raiseDocFee = await api(
      `/api/doctors/${testDoctorId}`,
      { method: 'PATCH', body: JSON.stringify({ renewalFeeBdt: 1500 }) },
      superToken,
    );
    assert.equal(raiseDocFee.status, 200);
    assert.equal(raiseDocFee.data.doctor.renewalFeePaisa, bdtToPaisa(1500));

    // Reschedule existing consult3 -> preserved historical fee remains ৳1,200 (120000 paisa)
    const rescheduleConsult3 = await api(
      `/api/appointments/${consult3Id}`,
      { method: 'PATCH', body: JSON.stringify({ startTime: '12:30' }) },
      recToken,
    );
    assert.equal(rescheduleConsult3.status, 200);
    assert.equal(rescheduleConsult3.data.appointment.consultationFeePaisa, bdtToPaisa(1200));

    // Consultation Waiver RBAC: Receptionist blocked (403); Manager allowed (200) with reason
    const waiverConsultDate = addCalendarDaysIso(consult3Date, 5);
    const recWaiverBlocked = await api(
      '/api/appointments',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-10',
          machineId: null,
          cabinId: consultCabinId,
          doctorRecordId: testDoctorId,
          appointmentDate: waiverConsultDate,
          startTime: '16:00',
          durationMinutes: 30,
          appointmentType: 'Doctor Consultation',
          feeWaived: true,
          feeWaiverReason: 'Receptionist attempt',
        }),
      },
      recToken,
    );
    assert.equal(recWaiverBlocked.status, 403);

    const mgrWaiverOk = await api(
      '/api/appointments',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-10',
          machineId: null,
          cabinId: consultCabinId,
          doctorRecordId: testDoctorId,
          appointmentDate: waiverConsultDate,
          startTime: '16:00',
          durationMinutes: 30,
          appointmentType: 'Doctor Consultation',
          feeWaived: true,
          feeWaiverReason: 'Compassionate executive fee waiver',
        }),
      },
      mgrToken,
    );
    assert.equal(mgrWaiverOk.status, 201);
    assert.equal(mgrWaiverOk.data.appointment.feeWaived, true);
    assert.equal(mgrWaiverOk.data.appointment.consultationFeePaisa, 0);

    // Pay & Verify Consultation #3 Renewal Fee (৳1,200)
    const consultPayRes = await api(
      '/api/payments',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-10',
          serviceType: 'CONSULTATION',
          appointmentId: consult3Id,
          paymentDatetime: `${today}T12:35`,
          amountBdt: 1200,
          paymentMethod: 'Cash',
          confirmCashImmediately: true,
        }),
      },
      accToken,
    );
    assert.equal(consultPayRes.status, 201);
    assert.equal(consultPayRes.data.payment.serviceType, 'CONSULTATION');
    assert.equal(consultPayRes.data.payment.appointmentId, consult3Id);
    assert.equal(consultPayRes.data.payment.verificationStatus, 'Verified');

    // 9. Multi-Service Enrollments, 45-Day Deadline Extension, Multi-Service Payments, Installments & Refunds
    const mfsPayDetox = await api(
      '/api/payments',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-7',
          serviceEnrollmentId: detox20.id,
          serviceType: 'DETOX',
          paymentDatetime: `${today}T13:00`,
          amountBdt: 25000,
          paymentMethod: 'bKash/MFS',
          providerType: 'MFS',
          providerId: 'mfs-1',
          externalTrxId: 'DTX882910Z',
          maskedSenderAccount: '017****9988',
        }),
      },
      recToken,
    );
    assert.equal(mfsPayDetox.status, 201);
    const detoxPayId = mfsPayDetox.data.payment.id as string;
    assert.equal(mfsPayDetox.data.payment.serviceEnrollmentId, detox20.id);

    // Duplicate TrxID rejected on Detox payment too
    const dupDetoxTrx = await api(
      '/api/payments',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-7',
          serviceEnrollmentId: detox20.id,
          serviceType: 'DETOX',
          paymentDatetime: `${today}T13:10`,
          amountBdt: 5000,
          paymentMethod: 'bKash/MFS',
          providerType: 'MFS',
          providerId: 'mfs-1',
          externalTrxId: 'DTX882910Z',
        }),
      },
      recToken,
    );
    assert.equal(dupDetoxTrx.status, 409);

    // Verify Detox payment + check Receipt + Diet Card cash payment + Installment + Partial Refund
    const verifyDetoxPay = await api(`/api/payments/${detoxPayId}/verify`, { method: 'POST' }, accToken);
    assert.equal(verifyDetoxPay.status, 200);

    const receiptRes = await api(`/api/payments/${detoxPayId}/receipt`, {}, recToken);
    assert.equal(receiptRes.status, 200);
    assert.equal(receiptRes.data.receipt.serviceType, 'DETOX');
    assert.equal(receiptRes.data.receipt.serviceEnrollmentId, detox20.id);

    const dietCashPay = await api(
      '/api/payments',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-7',
          serviceEnrollmentId: dietEnrollment.id,
          serviceType: 'DIET_CARD',
          paymentDatetime: `${today}T13:20`,
          amountBdt: 2500,
          paymentMethod: 'Cash',
          confirmCashImmediately: true,
        }),
      },
      accToken,
    );
    assert.equal(dietCashPay.status, 201);
    assert.equal(dietCashPay.data.payment.serviceType, 'DIET_CARD');

    const detoxInstallment = await api(
      '/api/payments/installments',
      {
        method: 'POST',
        body: JSON.stringify({
          serviceEnrollmentId: detox20.id,
          patientId: 'pat-7',
          installmentNumber: 1,
          dueDate: addCalendarDaysIso(today, 20),
          amountBdt: 15000,
          notes: 'Detox balance installment',
        }),
      },
      mgrToken,
    );
    assert.equal(detoxInstallment.status, 201);

    const detoxRefund = await api(
      '/api/payments/refunds',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: 'pat-7',
          serviceEnrollmentId: detox20.id,
          serviceType: 'DETOX',
          paymentId: detoxPayId,
          refundDate: today,
          amountBdt: 5000,
          refundMethod: 'Cash',
          reason: 'Partial adjustment on detox regimen',
        }),
      },
      accToken,
    );
    assert.equal(detoxRefund.status, 201);
    assert.equal(detoxRefund.data.refund.verificationStatus, 'Pending Verification');

    const verifyDetoxRefund = await api(
      `/api/payments/refunds/${detoxRefund.data.refund.id}/verify`,
      { method: 'POST' },
      accToken,
    );
    assert.equal(verifyDetoxRefund.status, 200);
    assert.equal(verifyDetoxRefund.data.refund.verificationStatus, 'Verified');

    // 45-Day Payment Deadline Extension governance: Receptionist blocked 403, Accountant succeeds preserving originalPaymentDeadlineDate
    const extendedDeadline = addCalendarDaysIso(detox20.paymentDeadlineDate, 15);
    const recExtendBlocked = await api(
      `/api/service-enrollments/${detox20.id}/extend-deadline`,
      {
        method: 'POST',
        body: JSON.stringify({
          nextDeadlineDate: extendedDeadline,
          reason: 'Receptionist should not extend deadline',
        }),
      },
      recToken,
    );
    assert.equal(recExtendBlocked.status, 403);

    const accExtendOk = await api(
      `/api/service-enrollments/${detox20.id}/extend-deadline`,
      {
        method: 'POST',
        body: JSON.stringify({
          nextDeadlineDate: extendedDeadline,
          reason: 'Approved 15-day installment grace period',
        }),
      },
      accToken,
    );
    assert.equal(accExtendOk.status, 200);
    assert.equal(accExtendOk.data.enrollment.paymentDeadlineDate, extendedDeadline);
    assert.equal(accExtendOk.data.enrollment.originalPaymentDeadlineDate, detox20.paymentDeadlineDate);

    // 10. Patient 360, Dashboard & Reports Multi-Service Integration + Audit Trail Verification
    const pat7Profile = await api('/api/patients/pat-7/profile', {}, recToken);
    assert.equal(pat7Profile.status, 200);
    assert.ok(pat7Profile.data.detoxEnrollments.some((e: any) => e.id === detox20.id));
    assert.equal(pat7Profile.data.detoxSessions.length, 20);
    assert.ok(pat7Profile.data.dietCards.some((c: any) => c.id === dietCard.id));
    assert.equal(pat7Profile.data.dietDailyLogs.length, 2);
    const detoxBalRow = pat7Profile.data.serviceBalances.find((b: any) => b.id === detox20.id);
    assert.ok(detoxBalRow);
    // Detox net 40,000 - verified 25,000 + verified refund 5,000 = 20,000 remaining
    assert.equal(detoxBalRow.remainingBalancePaisa, bdtToPaisa(20000));

    const pat10Profile = await api('/api/patients/pat-10/profile', {}, recToken);
    assert.equal(pat10Profile.status, 200);
    assert.ok(pat10Profile.data.consultations.length >= 4);
    assert.equal(pat10Profile.data.consultationEntitlement.anchorDate, consult1Date);

    const dashRes = await api('/api/dashboard', {}, accToken);
    assert.equal(dashRes.status, 200);
    assert.ok(dashRes.data.kpis.serviceEnrollmentsByType.DETOX >= 1);
    assert.ok(dashRes.data.kpis.serviceEnrollmentsByType.DIET_CARD >= 1);
    assert.ok(dashRes.data.kpis.activeDietCardsCount >= 1);
    assert.ok(dashRes.data.kpis.consultationRevenuePaisa >= bdtToPaisa(1200));
    assert.ok(dashRes.data.kpis.todaysDetoxSessions >= 2);
    assert.ok(Array.isArray(dashRes.data.widgets.dietCardsDueReview));
    assert.ok(dashRes.data.widgets.dietCardsDueReview.some((c: any) => c.id === dietCard.id));
    assert.ok(Array.isArray(dashRes.data.widgets.overduePaymentDeadlines));

    const reportsRes = await api(
      `/api/reports?from=${addCalendarDaysIso(today, -60)}&to=${addCalendarDaysIso(today, 60)}`,
      {},
      accToken,
    );
    assert.equal(reportsRes.status, 200);
    assert.equal(reportsRes.data.serviceBreakdown.length, 4);
    const detoxSvcRow = reportsRes.data.serviceBreakdown.find((s: any) => s.serviceType === 'DETOX');
    assert.ok(detoxSvcRow);
    assert.ok(detoxSvcRow.verifiedCollectionsPaisa >= bdtToPaisa(25000));
    assert.ok(detoxSvcRow.verifiedRefundsPaisa >= bdtToPaisa(5000));
    assert.ok(reportsRes.data.operationalKpis.completedDetoxSessions >= 20);
    assert.ok(reportsRes.data.operationalKpis.activeDietCards >= 1);
    assert.ok(reportsRes.data.consultationMetrics.waivedCount >= 1);
    assert.ok(reportsRes.data.consultationMetrics.totalConsultationCollectedPaisa >= bdtToPaisa(1200));

    const auditRes = await api('/api/audit-logs', {}, superToken);
    assert.equal(auditRes.status, 200);
    assert.ok(auditRes.data.logs.some((l: any) => l.action === 'DOCTOR_FEE_UPDATE'));
    assert.ok(auditRes.data.logs.some((l: any) => l.action === 'CONSULTATION_FEE_WAIVER'));
    assert.ok(auditRes.data.logs.some((l: any) => l.action === 'PAYMENT_DEADLINE_EXTEND'));
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
    setRepositoryForTesting(null);
  }
});

test('PostgresRepository Phase 3 SQL queries & parameters (doctors, cabins, expense_categories, detox, diet_cards, appointments, payments)', async () => {
  const executedQueries: Array<{ sql: string; params?: unknown[] }> = [];
  const mockClient = {
    query: async (sql: string, params?: unknown[]) => {
      executedQueries.push({ sql: sql.trim(), params });
      if (sql.includes('SELECT COUNT(*)::int AS cnt FROM clinic_settings')) {
        return { rows: [{ cnt: 1 }] };
      }
      if (sql.includes('SELECT setting_key FROM system_flags')) {
        return {
          rows: [
            { setting_key: 'migration_0001_applied' },
            { setting_key: 'migration_0002_applied' },
          ],
        };
      }
      if (sql.includes('FROM doctors')) {
        return {
          rows: [
            {
              id: 'doc-pg-1',
              doctor_code: 'DOC-101',
              staff_profile_id: null,
              legacy_staff_id: null,
              name: 'Dr. PG Test',
              phone: '01711000101',
              specialization: 'Cardiology',
              qualification: 'MBBS, MD',
              bmdc_number: 'A-12345',
              working_days: 'Sat-Thu',
              working_hours: '09:00-17:00',
              consultation_fee_paisa: 150000,
              renewal_fee_paisa: 120000,
              availability: 'Sat-Thu',
              default_cabin_id: 'cab-pg-1',
              status: 'Active',
              notes: '',
              created_at: new Date('2026-12-01T00:00:00Z'),
              updated_at: new Date('2026-12-01T00:00:00Z'),
            },
          ],
        };
      }
      return { rows: [] };
    },
    release: () => {},
  } as unknown as PoolClient;

  const mockPool = {
    connect: async () => mockClient,
    query: mockClient.query,
  } as unknown as Pool;

  const pgRepo = new PostgresRepository(mockPool);
  await pgRepo.withTransaction(async (tx) => {
    await tx.insertCabin({
      id: 'cab-pg-1',
      cabinNumber: 'CAB-PG-1',
      cabinName: 'PG Detox Cabin',
      cabinType: 'Detox',
      status: 'Available',
      notes: '',
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-10T00:00:00Z',
    });
    await tx.insertDoctor({
      id: 'doc-pg-1',
      doctorCode: 'DOC-101',
      staffProfileId: null,
      legacyStaffId: null,
      name: 'Dr. PG Test',
      phone: '01711000101',
      specialization: 'Cardiology',
      qualification: 'MBBS, MD',
      bmdcNumber: 'A-12345',
      workingDays: 'Sat-Thu',
      workingHours: '09:00-17:00',
      consultationFeePaisa: 150000,
      renewalFeePaisa: 120000,
      availability: 'Sat-Thu',
      defaultCabinId: 'cab-pg-1',
      status: 'Active',
      notes: '',
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-10T00:00:00Z',
    });
    const docs = await tx.listDoctors();
    assert.equal(docs.length, 1);
    assert.equal(docs[0].renewalFeePaisa, 120000);

    await tx.insertExpenseCategory({
      id: 'cat-pg-1',
      code: 'CAT-101',
      name: 'PG Diagnostics',
      description: 'Diagnostics',
      isSystem: false,
      status: 'Active',
      createdBy: 'usr-main-1',
      createdAt: '2026-12-10T00:00:00Z',
      updatedAt: '2026-12-10T00:00:00Z',
    });

    await tx.insertDetoxSession({
      id: 'dses-pg-1',
      sessionCode: 'DTX-1001',
      enrollmentId: 'enr-pg-1',
      patientId: 'pat-1',
      sessionNumber: 1,
      sessionDate: '2026-12-12',
      startTime: '09:00',
      endTime: '09:40',
      cabinId: 'cab-pg-1',
      doctorId: 'doc-pg-1',
      staffId: 'stf-1',
      detoxRegimen: 'EDTA',
      vitalsNotes: 'BP 120/80',
      notes: '',
      status: 'Completed',
      appointmentId: null,
      createdAt: '2026-12-12T00:00:00Z',
      updatedAt: '2026-12-12T00:00:00Z',
    });

    await tx.insertDietCard({
      id: 'dcard-pg-1',
      cardCode: 'CRD-1001',
      enrollmentId: 'enr-pg-2',
      patientId: 'pat-1',
      assignedDoctorId: 'doc-pg-1',
      title: 'PG Diet Plan',
      startDate: '2026-12-12',
      reviewDate: '2026-12-20',
      endDate: null,
      mealPlan: { breakfast: 'Oats' },
      dietaryRestrictions: 'Low salt',
      clinicalGoals: 'BP control',
      status: 'Active',
      notes: '',
      createdAt: '2026-12-12T00:00:00Z',
      updatedAt: '2026-12-12T00:00:00Z',
    });

    await tx.insertDietDailyLog({
      id: 'dlog-pg-1',
      dietCardId: 'dcard-pg-1',
      enrollmentId: 'enr-pg-2',
      patientId: 'pat-1',
      logDate: '2026-12-12',
      adherenceStatus: 'Followed',
      mealsSummary: { breakfast: 'Oats' },
      weightKgTenths: 685,
      bpReading: '122/78',
      symptomsNotes: 'None',
      notes: '',
      recordedById: 'usr-op-1',
      recordedByName: 'Nusrat Jahan',
      createdAt: '2026-12-12T00:00:00Z',
      updatedAt: '2026-12-12T00:00:00Z',
    });

    await tx.insertAppointment({
      id: 'apt-pg-1',
      appointmentCode: 'APT-PG-1',
      patientId: 'pat-1',
      patientName: 'Abdul Karim',
      patientCode: 'LHC-P-1001',
      treatmentId: null,
      serviceEnrollmentId: null,
      machineId: '',
      machineName: '',
      cabinId: 'cab-pg-1',
      staffId: null,
      staffName: null,
      doctorId: null,
      doctorRecordId: 'doc-pg-1',
      doctorName: 'Dr. PG Test',
      appointmentDate: '2026-12-15',
      startTime: '11:00',
      endTime: '11:30',
      durationMinutes: 30,
      appointmentType: 'Doctor Consultation',
      serviceType: 'CONSULTATION',
      sessionNumber: null,
      feePolicyApplied: 'Renewal Fee',
      consultationFeePaisa: 0,
      feeWaived: true,
      feeWaiverReason: 'PG waiver test',
      status: 'Scheduled',
      notes: '',
      createdAt: '2026-12-12T00:00:00Z',
      updatedAt: '2026-12-12T00:00:00Z',
    });
  });

  const aptInsert = executedQueries.find((q) => q.sql.startsWith('INSERT INTO appointments'));
  assert.ok(aptInsert?.params);
  assert.equal(aptInsert.params[5], null); // empty machineId stored as NULL in PostgreSQL
  assert.equal(aptInsert.params[19], true); // fee_waived
  assert.equal(aptInsert.params[20], 'PG waiver test');
  assert.ok(executedQueries.some((q) => q.sql.startsWith('INSERT INTO cabins')));
  assert.ok(executedQueries.some((q) => q.sql.startsWith('INSERT INTO doctors')));
  assert.ok(executedQueries.some((q) => q.sql.startsWith('INSERT INTO expense_categories')));
  assert.ok(executedQueries.some((q) => q.sql.startsWith('INSERT INTO detox_sessions')));
  assert.ok(executedQueries.some((q) => q.sql.startsWith('INSERT INTO diet_cards')));
  assert.ok(executedQueries.some((q) => q.sql.startsWith('INSERT INTO diet_daily_logs')));
  assert.ok(executedQueries.some((q) => q.sql === 'COMMIT'));
});

test('PostgresRepository logs connection/initialization errors server-side while /api/health keeps its safe response structure', async () => {
  const simulatedError = new Error('Simulated PostgreSQL TLS handshake failure: self-signed certificate');
  const failingPool = {
    connect: async () => {
      throw simulatedError;
    },
    query: async () => {
      throw simulatedError;
    },
  } as unknown as Pool;

  const pgRepo = new PostgresRepository(failingPool);
  setRepositoryForTesting(pgRepo);

  const capturedErrors: string[] = [];
  const originalConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    capturedErrors.push(args.map((a) => String(a)).join(' '));
  };

  const app = createApiApp({ disableRateLimit: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const res = await fetch(`http://127.0.0.1:${address.port}/api/health`);
    assert.equal(res.status, 503);
    const body = (await res.json()) as {
      ok: boolean;
      service: string;
      storage: {
        mode: string;
        postgresConfigured: boolean;
        postgresConnected: boolean;
        runtimeEnvironment: string;
        environmentMode: string;
        notice: string;
      };
    };

    assert.equal(body.ok, false);
    assert.equal(body.service, 'lid-heart-center-erp');
    assert.equal(body.storage.mode, 'postgresql');
    assert.equal(body.storage.postgresConfigured, true);
    assert.equal(body.storage.postgresConnected, false);
    assert.ok(['preview', 'development', 'production'].includes(body.storage.runtimeEnvironment));
    assert.equal(
      body.storage.notice,
      body.storage.runtimeEnvironment === 'production'
        ? 'Production database unavailable. Contact your system administrator.'
        : 'PostgreSQL is configured but currently unreachable.',
    );

    // Public API response must not expose internal DB error details
    const rawBody = JSON.stringify(body);
    assert.equal(rawBody.includes('self-signed certificate'), false);
    assert.equal(rawBody.includes('TLS handshake'), false);

    // Server-side console.error must log both initialization step and connection failure
    assert.ok(
      capturedErrors.some(
        (line) =>
          line.includes('PostgreSQL initialization failed during step "connect":') &&
          line.includes('Simulated PostgreSQL TLS handshake failure'),
      ),
      'Expected server-side initialization step error log',
    );
    assert.ok(
      capturedErrors.some(
        (line) =>
          line.includes('PostgreSQL connection/initialization failed:') &&
          line.includes('Simulated PostgreSQL TLS handshake failure'),
      ),
      'Expected server-side PostgreSQL connection/initialization failure log',
    );
  } finally {
    console.error = originalConsoleError;
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
    setRepositoryForTesting(null);
  }
});

test('Production runtime refuses MemoryPreviewRepository fallback and buildInitialDataset always seeds clean production data', async () => {
  const prevNodeEnv = process.env['NODE_ENV'];
  const prevAppEnv = process.env['APP_ENV'];
  const prevErpMode = process.env['ERP_ENV_MODE'];
  const prevAppUrl = process.env['APP_URL'];
  const prevDbUrl = process.env['DATABASE_URL'];
  const prevPgHost = process.env['PGHOST'];
  const prevPgDb = process.env['PGDATABASE'];
  const prevPgUser = process.env['PGUSER'];
  const prevPgPass = process.env['PGPASSWORD'];

  try {
    // 1. buildInitialDataset never returns demo staff, patients, or financial data even outside production env vars
    delete process.env['APP_ENV'];
    delete process.env['ERP_ENV_MODE'];
    delete process.env['APP_URL'];
    process.env['NODE_ENV'] = 'development';
    const initial = buildInitialDataset();
    assert.equal(initial.settings.environmentMode, 'production');
    assert.equal(initial.users.length, 1);
    assert.equal(initial.users[0].email, 'owner@lidheartcenter.com');
    assert.equal(initial.patients.length, 0);
    assert.equal(initial.payments.length, 0);
    assert.equal(initial.expenses.length, 0);
    assert.equal(initial.seminars.length, 0);

    // 2. Explicit APP_ENV=production without PostgreSQL config refuses in-memory fallback and returns safe 503
    delete process.env['DATABASE_URL'];
    delete process.env['PGHOST'];
    delete process.env['PGDATABASE'];
    delete process.env['PGUSER'];
    delete process.env['PGPASSWORD'];
    process.env['APP_ENV'] = 'production';
    process.env['NODE_ENV'] = 'production';
    assert.equal(isProductionRuntime(), true);

    setRepositoryForTesting(null);
    const repo = getRepository();
    const status = await repo.getStorageStatus();
    assert.equal(status.mode, 'postgresql');
    assert.equal(status.postgresConfigured, false);
    assert.equal(status.postgresConnected, false);
    assert.equal(status.runtimeEnvironment, 'production');
    assert.equal(status.environmentMode, 'production');
    assert.equal(status.notice, 'Production database unavailable. Contact your system administrator.');

    const app = createApiApp({ disableRateLimit: true });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      const base = `http://127.0.0.1:${address.port}`;

      const healthRes = await fetch(`${base}/api/health`);
      assert.equal(healthRes.status, 503);
      const healthBody = (await healthRes.json()) as {
        ok: boolean;
        storage: { mode: string; postgresConnected: boolean; runtimeEnvironment: string };
      };
      assert.equal(healthBody.ok, false);
      assert.equal(healthBody.storage.mode, 'postgresql');
      assert.equal(healthBody.storage.postgresConnected, false);
      assert.equal(healthBody.storage.runtimeEnvironment, 'production');

      const bootRes = await fetch(`${base}/api/auth/bootstrap-status`);
      assert.equal(bootRes.status, 503);
      const bootBody = (await bootRes.json()) as Record<string, any>;
      assert.equal(bootBody.serviceUnavailable, true);
      assert.equal('demoAccounts' in bootBody, false);

      const loginRes = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ email: 'owner@lidheartcenter.com', password: 'AnyPassword#1' }),
      });
      assert.equal(loginRes.status, 503);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }
  } finally {
    setRepositoryForTesting(null);
    if (prevNodeEnv === undefined) delete process.env['NODE_ENV'];
    else process.env['NODE_ENV'] = prevNodeEnv;
    if (prevAppEnv === undefined) delete process.env['APP_ENV'];
    else process.env['APP_ENV'] = prevAppEnv;
    if (prevErpMode === undefined) delete process.env['ERP_ENV_MODE'];
    else process.env['ERP_ENV_MODE'] = prevErpMode;
    if (prevAppUrl === undefined) delete process.env['APP_URL'];
    else process.env['APP_URL'] = prevAppUrl;
    if (prevDbUrl === undefined) delete process.env['DATABASE_URL'];
    else process.env['DATABASE_URL'] = prevDbUrl;
    if (prevPgHost === undefined) delete process.env['PGHOST'];
    else process.env['PGHOST'] = prevPgHost;
    if (prevPgDb === undefined) delete process.env['PGDATABASE'];
    else process.env['PGDATABASE'] = prevPgDb;
    if (prevPgUser === undefined) delete process.env['PGUSER'];
    else process.env['PGUSER'] = prevPgUser;
    if (prevPgPass === undefined) delete process.env['PGPASSWORD'];
    else process.env['PGPASSWORD'] = prevPgPass;
  }
});




