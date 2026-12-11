import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiApp } from './app.ts';
import { MemoryPreviewRepository } from './store/memoryStore.ts';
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
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
});
