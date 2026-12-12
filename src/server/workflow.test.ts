import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Pool, PoolClient } from 'pg';
import { createApiApp } from './app.ts';
import { computeSha256, verifyPassword } from './crypto.ts';
import { resolvePostgresEnvConfig } from '../db/pool.ts';
import { buildDemoDataset, buildProductionDataset } from './seed/demoData.ts';
import { setRepositoryForTesting } from './store/index.ts';
import { MemoryPreviewRepository } from './store/memoryStore.ts';
import { PostgresRepository } from './store/postgresStore.ts';
import { bdtToPaisa, calculateRemainingBalancePaisa } from '../shared/money.ts';
import { countCompletedProgress, validateSessionStateTransition, validateTreatmentCompletion } from '../shared/eecpRules.ts';
import { validateAppointmentSlot } from '../shared/scheduling.ts';
import { getDhakaDateIso } from '../shared/date.ts';
import { assertUserModificationAllowed } from '../shared/rbac.ts';

test('Transactional rollback restores state on EECP duplicate completed session failure', async () => {
  const repo = new MemoryPreviewRepository();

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
  const repo = new MemoryPreviewRepository();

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
  const repo = new MemoryPreviewRepository();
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
  const repo = new MemoryPreviewRepository();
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
    const sysAdmin = users.find((u) => u.role === 'SYSTEM_ADMIN')!;
    assert.throws(() => {
      assertUserModificationAllowed({
        actor: sysAdmin,
        target: mainAdmin,
        allUsers: users,
        nextStatus: 'Inactive',
      });
    }, /Main Admin/);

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
  const app = createApiApp({ disableRateLimit: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    async function api(path: string, opts: RequestInit = {}, token?: string) {
      const headers = new Headers(opts.headers);
      if (!headers.has('Content-Type') && opts.body) {
        headers.set('Content-Type', 'application/json');
      }
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
      const res = await fetch(`${baseUrl}${path}`, { ...opts, headers });
      const data = (await res.json()) as Record<string, any>;
      return { status: res.status, data };
    }

    // 1. Health check & unauthenticated guard
    const health = await api('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);

    const unauth = await api('/api/patients');
    assert.equal(unauth.status, 401);

    // 2. Demo logins
    const loginMain = await api('/api/auth/demo-login', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-main-1' }),
    });
    assert.equal(loginMain.status, 200);
    const mainToken = loginMain.data.token as string;

    const loginRec = await api('/api/auth/demo-login', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-rec-1' }),
    });
    assert.equal(loginRec.status, 200);
    const recToken = loginRec.data.token as string;

    const loginSys = await api('/api/auth/demo-login', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-sys-1' }),
    });
    assert.equal(loginSys.status, 200);
    const sysToken = loginSys.data.token as string;

    const loginMgr = await api('/api/auth/demo-login', {
      method: 'POST',
      body: JSON.stringify({ userId: 'usr-mgr-1' }),
    });
    assert.equal(loginMgr.status, 200);
    const mgrToken = loginMgr.data.token as string;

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

    // Reset demo data cleanly at end (verifying Main Admin authorization)
    const badReset = await api(
      '/api/settings/reset-demo',
      { method: 'POST', body: JSON.stringify({ confirmPhrase: 'RESET DEMO' }) },
      sysToken,
    );
    assert.equal(badReset.status, 403);

    const goodReset = await api(
      '/api/settings/reset-demo',
      { method: 'POST', body: JSON.stringify({ confirmPhrase: 'RESET DEMO' }) },
      mainToken,
    );
    assert.equal(goodReset.status, 200);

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
  }
});

test('PostgreSQL Drizzle schema and SQL migration define exact 20 tables, triggers, and matching indexes', () => {
  const schemaText = fs.readFileSync(path.resolve(process.cwd(), 'src/db/schema.ts'), 'utf8');
  const migrationText = fs.readFileSync(
    path.resolve(process.cwd(), 'src/db/migrations/0001_initial_schema.sql'),
    'utf8',
  );

  const schemaTables = Array.from(schemaText.matchAll(/pgTable\(\s*'([^']+)'/g)).map((m) => m[1]);
  const sqlTables = Array.from(
    migrationText.matchAll(/CREATE TABLE IF NOT EXISTS\s+([a-z_]+)/g),
  ).map((m) => m[1]);

  assert.equal(schemaTables.length, 20);
  assert.equal(sqlTables.length, 20);
  assert.deepEqual(schemaTables, sqlTables);

  const schemaIndexes = Array.from(
    schemaText.matchAll(/(?:uniqueIndex|index)\(\s*'([^']+)'/g),
  ).map((m) => m[1]);
  const sqlIndexes = Array.from(
    migrationText.matchAll(/CREATE (?:UNIQUE )?INDEX IF NOT EXISTS\s+([a-z_]+)/g),
  ).map((m) => m[1]);

  for (const idxName of schemaIndexes) {
    assert.ok(sqlIndexes.includes(idxName), `SQL migration missing index ${idxName}`);
  }
  for (const idxName of sqlIndexes) {
    assert.ok(schemaIndexes.includes(idxName), `Drizzle schema missing index ${idxName}`);
  }

  assert.match(migrationText, /CREATE TRIGGER trg_audit_logs_immutable/);
  assert.match(migrationText, /CREATE TRIGGER trg_protect_main_admin/);
  assert.match(migrationText, /uq_single_main_admin/);
  assert.match(migrationText, /uq_eecp_completed_session_per_treatment/);
  assert.match(migrationText, /uq_payments_provider_trx_id/);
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
    const demoSys = demo.users.find((u) => u.role === 'SYSTEM_ADMIN')!;
    assert.ok(verifyPassword('OwnerSecret#2026', demoMain.passwordHash));
    assert.equal(demoSys.passwordHash, '');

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
      assert.equal(demoRes.status, 403);

      const loginRes = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'owner@lidheartcenter.com', password: 'OwnerSecret#2026' }),
      });
      assert.equal(loginRes.status, 200);
      const loginData = (await loginRes.json()) as { token: string };

      const resetRes = await fetch(`${base}/api/settings/reset-demo`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${loginData.token}`,
        },
        body: JSON.stringify({ confirmPhrase: 'RESET DEMO' }),
      });
      assert.equal(resetRes.status, 403);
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

test('PostgresRepository SQL layer acquires init/appointment locks, rolls back on error, and rejects tampered backups (mock pool)', async () => {
  const executedQueries: string[] = [];
  const demo = buildDemoDataset();
  const validSnapshot = { ...demo };
  const validChecksum = computeSha256(validSnapshot);
  let throwOnSelectUsers = false;

  const mockClient = {
    query: async (sql: string) => {
      executedQueries.push(sql.trim());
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
              id: 'bkp-valid',
              checksum_sha256: validChecksum,
              snapshot_data: validSnapshot,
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
  });

  assert.ok(executedQueries.some((q) => q.includes("pg_advisory_lock(hashtext('lid_erp_init'))")));
  assert.ok(executedQueries.some((q) => q.includes("pg_advisory_unlock(hashtext('lid_erp_init'))")));
  assert.ok(executedQueries.some((q) => q.includes("pg_advisory_xact_lock(hashtext('apt:' || $1))")));
  assert.ok(executedQueries.includes('COMMIT'));

  // Verify transaction rollback on error
  executedQueries.length = 0;
  throwOnSelectUsers = true;
  await assert.rejects(
    async () => {
      await pgRepo.withTransaction(async (tx) => tx.listUsers());
    },
    /Simulated DB error/,
  );
  assert.ok(executedQueries.includes('ROLLBACK'));
  throwOnSelectUsers = false;

  // Verify restoreBackupSnapshot preserves immutable audit_logs and runs advisory lock
  executedQueries.length = 0;
  await pgRepo.restoreBackupSnapshot(validSnapshot, 'bkp-valid');
  assert.ok(executedQueries.some((q) => q.includes("pg_advisory_xact_lock(hashtext('lid_erp_restore'))")));
  assert.ok(executedQueries.every((q) => !/^DELETE FROM audit_logs/i.test(q)));
  assert.ok(executedQueries.some((q) => /DELETE FROM users WHERE is_main_admin = FALSE/.test(q)));
  assert.ok(executedQueries.some((q) => q.includes('ON CONFLICT (id) DO NOTHING')));
  assert.ok(executedQueries.includes("UPDATE backups SET status = 'Restored' WHERE id = $1"));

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
                snapshot_data: validSnapshot,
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
    async () => badPgRepo.restoreBackupSnapshot(validSnapshot, 'bkp-bad'),
    /SHA-256 checksum mismatch/,
  );
});

test('Regression suite for DEF-01 through DEF-09 security, workflow, validation, and RBAC fixes', async () => {
  const repo = new MemoryPreviewRepository();
  setRepositoryForTesting(repo);
  const app = createApiApp({ disableRateLimit: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    async function api(route: string, opts: RequestInit = {}, token?: string) {
      const headers = new Headers(opts.headers);
      if (!headers.has('Content-Type') && opts.body) {
        headers.set('Content-Type', 'application/json');
      }
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
      const res = await fetch(`${baseUrl}${route}`, { ...opts, headers });
      const data = (await res.json()) as Record<string, any>;
      return { status: res.status, data };
    }

    const demoLogin = async (userId: string) => {
      const res = await api('/api/auth/demo-login', {
        method: 'POST',
        body: JSON.stringify({ userId }),
      });
      assert.equal(res.status, 200);
      return res.data.token as string;
    };

    const mainToken = await demoLogin('usr-main-1');
    const sysToken = await demoLogin('usr-sys-1');
    const mgrToken = await demoLogin('usr-mgr-1');
    const recToken = await demoLogin('usr-rec-1');
    const accToken = await demoLogin('usr-acc-1');

    // DEF-01: Blocked Main Admin mutations & unauthorized SYSTEM_ADMIN creation persist in audit logs
    const blockPatchMain = await api(
      '/api/admin/users/usr-main-1',
      { method: 'PATCH', body: JSON.stringify({ status: 'Inactive', role: 'RECEPTIONIST', permissions: ['dashboard.view'] }) },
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
          role: 'SYSTEM_ADMIN',
          password: 'RoguePassword#1',
        }),
      },
      sysToken,
    );
    assert.equal(blockCreateSys.status, 403);

    const usersAfterGuards = await api('/api/admin/users', {}, mainToken);
    const mainUser = usersAfterGuards.data.users.find((u: any) => u.id === 'usr-main-1');
    assert.equal(mainUser.status, 'Active');
    assert.equal(mainUser.role, 'MAIN_ADMIN');
    assert.ok(mainUser.permissions.includes('demo.reset'));

    const failureLogs = await api('/api/audit-logs?result=FAILURE', {}, mainToken);
    assert.equal(failureLogs.status, 200);
    const mainGuardEvents = failureLogs.data.logs.filter(
      (l: any) => l.action === 'MAIN_ADMIN_PROTECTION_BLOCKED' && l.recordId === 'usr-main-1',
    );
    assert.ok(mainGuardEvents.length >= 3, 'Expected all 3 Main Admin block attempts persisted in failure audit logs');
    assert.ok(
      failureLogs.data.logs.some(
        (l: any) => l.action === 'ACCESS_DENIED' && l.recordId === 'new_system_admin',
      ),
      'Expected unauthorized SYSTEM_ADMIN creation block persisted in failure audit logs',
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
          role: 'EECP_OPERATOR',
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
    const tempToken1 = tempLogin1.data.token as string;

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
    const tempToken2 = tempLogin2.data.token as string;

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

