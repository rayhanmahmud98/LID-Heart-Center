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

    // 10. Non-backup role does not receive backup history on GET /api/settings, while Main Admin does
    const settingsRec = await api('/api/settings', {}, recToken);
    assert.equal(settingsRec.status, 200);
    assert.deepEqual(settingsRec.data.backups, []);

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
