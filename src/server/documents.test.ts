import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import {
  extractStaffShortCode,
  formatDhakaDisplayDateTime,
  formatDhakaYyMmDd,
  formatReceiptNumber,
  formatVoucherNumber,
  reconcileReceiptBalances,
} from '../shared/documentNumber.ts';
import { bdtToPaisa, numberToWordsBDT } from '../shared/money.ts';
import { createApiApp } from './app.ts';
import { hashPassword } from './crypto.ts';
import { buildDemoDataset } from './seed/demoData.ts';
import { setRepositoryForTesting } from './store/index.ts';
import { MemoryPreviewRepository } from './store/memoryStore.ts';
import { loadMigrationsFromDisk, MIGRATION_DEFINITIONS } from '../db/migrationRunner.ts';

test('Document number formatting uses Asia/Dhaka YYMMDD, 4-digit daily serial, and staff short code', () => {
  // 2026-12-25T18:30:00Z is 2026-12-26T00:30:00+06:00 (after midnight in Dhaka!)
  const afterDhakaMidnight = formatDhakaYyMmDd('2026-12-25T18:30:00.000Z');
  assert.equal(afterDhakaMidnight, '261226');

  // 2026-12-25T17:59:59Z is 2026-12-25T23:59:59+06:00 (still previous day in Dhaka!)
  const beforeDhakaMidnight = formatDhakaYyMmDd('2026-12-25T17:59:59.000Z');
  assert.equal(beforeDhakaMidnight, '261225');

  assert.equal(extractStaffShortCode('USR-002'), '02');
  assert.equal(extractStaffShortCode('EMP-014'), '14');
  assert.equal(extractStaffShortCode('USR-105'), '105');

  assert.equal(
    formatReceiptNumber({
      prefix: 'LHC',
      yyMmDd: '261226',
      dailySerial: 6,
      staffCode: 'USR-002',
    }),
    'LHC-261226-0006-02',
  );

  assert.equal(
    formatVoucherNumber({
      prefix: 'VCH',
      yyMmDd: '261226',
      dailySerial: 3,
      staffCode: 'USR-002',
    }),
    'VCH-261226-0003-02',
  );
});

test('Dhaka display date/time parser preserves local datetime-local values and converts UTC timestamps', () => {
  const local = formatDhakaDisplayDateTime('2026-12-26T14:05');
  assert.equal(local.date, '26/12/2026');
  assert.equal(local.time, '02:05 PM');
  assert.equal(local.yyMmDd, '261226');

  const utc = formatDhakaDisplayDateTime('2026-12-25T18:30:00.000Z');
  assert.equal(utc.date, '26/12/2026');
  assert.equal(utc.yyMmDd, '261226');
});

test('Receipt balance reconciliation enforces integer paisa math and derives PAID/DUE badge accurately', () => {
  const partial = reconcileReceiptBalances({
    previousBalancePaisa: bdtToPaisa(85000),
    amountPaisa: bdtToPaisa(30000),
    reportedRemainingPaisa: bdtToPaisa(55000),
    isVerified: true,
  });
  assert.equal(partial.previousBalancePaisa, 8500000);
  assert.equal(partial.cashPaidTodayPaisa, 3000000);
  assert.equal(partial.remainingDuePaisa, 5500000);
  assert.equal(partial.isReconciled, true);
  assert.equal(partial.paymentBadge, 'DUE');
  assert.equal(numberToWordsBDT(bdtToPaisa(30000)), 'Thirty Thousand Taka Only');

  const settled = reconcileReceiptBalances({
    previousBalancePaisa: bdtToPaisa(55000),
    amountPaisa: bdtToPaisa(55000),
    reportedRemainingPaisa: 0,
    isVerified: true,
  });
  assert.equal(settled.remainingDuePaisa, 0);
  assert.equal(settled.isReconciled, true);
  assert.equal(settled.paymentBadge, 'PAID');

  const mismatched = reconcileReceiptBalances({
    previousBalancePaisa: bdtToPaisa(85000),
    amountPaisa: bdtToPaisa(30000),
    reportedRemainingPaisa: bdtToPaisa(54999),
    isVerified: true,
  });
  assert.equal(mismatched.isReconciled, false);

  const pending = reconcileReceiptBalances({
    previousBalancePaisa: bdtToPaisa(85000),
    amountPaisa: bdtToPaisa(30000),
    isVerified: false,
  });
  // Pending payments must NOT reduce displayed remaining balance
  assert.equal(pending.remainingDuePaisa, 8500000);
  assert.equal(pending.paymentBadge, 'DUE');
});

test('Shared clinic-wide daily sequence resets on new Dhaka business date and never collides under concurrency', async () => {
  const repo = new MemoryPreviewRepository(buildDemoDataset());

  const day1Serials = await Promise.all(
    Array.from({ length: 12 }, () =>
      repo.withTransaction((tx) => tx.nextDailyDocumentSerial('RECEIPT', '261226')),
    ),
  );
  assert.deepEqual(
    [...day1Serials].sort((a, b) => a - b),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  );

  // Separate voucher sequence on same day starts independently at 1
  const vch1 = await repo.withTransaction((tx) => tx.nextDailyDocumentSerial('VOUCHER', '261226'));
  assert.equal(vch1, 1);

  // Next Dhaka day resets daily receipt counter back to 1
  const day2Serial = await repo.withTransaction((tx) => tx.nextDailyDocumentSerial('RECEIPT', '261227'));
  assert.equal(day2Serial, 1);
});

test('Migration 0007 is registered cleanly and contains idempotent DDL with document_sequences and CHECK constraints', () => {
  const migrations = loadMigrationsFromDisk();
  assert.equal(migrations.length, 7);
  assert.equal(MIGRATION_DEFINITIONS[6].filename, '0007_receipt_voucher_redesign.sql');

  const sql = fs.readFileSync(
    path.resolve(process.cwd(), 'src/db/migrations/0007_receipt_voucher_redesign.sql'),
    'utf8',
  );
  assert.match(sql, /CREATE TABLE IF NOT EXISTS document_sequences/);
  assert.match(sql, /cash_source IN \('Counter Cash', 'Petty Cash'\)/);
  assert.match(sql, /default_print_mode IN \('a4-dual', 'a5-single'\)/);
  assert.match(sql, /payee_phone/);
  assert.match(sql, /print_count/);
  assert.match(sql, /logo_url/);
});

test('End-to-end API: atomic numbering, overpayment rejection, physical-cash receipt payload, reprint audit trail, and voucher workflow', async () => {
  const fixturePassword = 'DocTestFixture#2026';
  const fixtureHash = hashPassword(fixturePassword);
  const dataset = buildDemoDataset();
  dataset.users = dataset.users.map((u) => ({ ...u, passwordHash: fixtureHash }));
  const repo = new MemoryPreviewRepository(dataset);
  setRepositoryForTesting(repo);
  const app = createApiApp({ disableRateLimit: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl =
    typeof addr === 'object' && addr ? `http://127.0.0.1:${addr.port}` : 'http://127.0.0.1:3000';

  interface SessionAuth {
    cookie: string;
    csrfToken: string;
  }

  const apiFetch = async (
    urlPath: string,
    opts: RequestInit = {},
    auth?: SessionAuth,
  ): Promise<Response> => {
    const headers = new Headers(opts.headers);
    headers.set('X-Requested-With', 'XMLHttpRequest');
    if (opts.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    if (auth) {
      headers.set('Cookie', auth.cookie);
      const method = (opts.method ?? 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
        headers.set('X-CSRF-Token', auth.csrfToken);
      }
    }
    return fetch(`${baseUrl}${urlPath}`, { ...opts, headers });
  };

  const login = async (email: string, password: string): Promise<SessionAuth> => {
    const res = await apiFetch('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    assert.equal(res.status, 200);
    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    const cookie = setCookies
      .map((raw) => raw.split(';')[0]?.trim())
      .filter((pair): pair is string => Boolean(pair && !pair.endsWith('=')))
      .join('; ');
    const data = (await res.json()) as { csrfToken?: string };
    assert.ok(cookie, 'Expected auth cookie');
    return { cookie, csrfToken: String(data.csrfToken ?? '') };
  };

  try {
    const adminAuth = await login('owner@lidheartcenter.com', fixturePassword);
    const receptionAuth = await login('reception@lidheartcenter.com', fixturePassword);

    // Update clinic branding & prefix to verify zero hardcoded branding on receipt/voucher
    const settingsRes = await apiFetch('/api/settings', {}, adminAuth);
    const settingsJson = (await settingsRes.json()) as { settings: Record<string, unknown> };
    const putSettings = await apiFetch(
      '/api/settings',
      {
        method: 'PUT',
        body: JSON.stringify({
          clinicName: 'Chattogram Heart & Vascular Test Clinic',
          address: 'Agrabad Commercial Area, Chattogram',
          phone: '+880 31-0001122',
          email: settingsJson.settings.email,
          operatingHoursStart: settingsJson.settings.operatingHoursStart,
          operatingHoursEnd: settingsJson.settings.operatingHoursEnd,
          appointmentDurationMinutes: settingsJson.settings.appointmentDurationMinutes,
          patientIdPrefix: settingsJson.settings.patientIdPrefix,
          receiptPrefix: 'LHC',
          voucherPrefix: 'VCH',
          defaultPackageFeeBdt: Math.round(Number(settingsJson.settings.defaultPackageFeePaisa) / 100),
          sessionTimeoutMinutes: settingsJson.settings.sessionTimeoutMinutes,
          enforceDuplicateTrxIdCheck: true,
          requireFollowUpReminderAlerts: true,
          backupRetentionDays: settingsJson.settings.backupRetentionDays,
          receiptHeaderSubtitle: 'Cardiology & Non-Invasive Care',
          receiptFooterText: 'Custom receipt footer note.',
          voucherFooterText: 'Custom voucher footer note.',
          defaultPrintMode: 'a4-dual',
        }),
      },
      adminAuth,
    );
    assert.equal(putSettings.status, 200);

    // Find an active enrollment with remaining balance >= 20,000 BDT
    const payListRes = await apiFetch('/api/payments', {}, adminAuth);
    const payListJson = (await payListRes.json()) as {
      serviceEnrollments: Array<{ id: string; patientId: string; remainingBalancePaisa: number }>;
    };
    const enrollment = payListJson.serviceEnrollments.find((e) => e.remainingBalancePaisa >= 2000000);
    assert.ok(enrollment, 'Expected active enrollment with >= 20,000 BDT remaining');

    // 1. Overpayment must be rejected
    const overpayRes = await apiFetch(
      '/api/payments',
      {
        method: 'POST',
        body: JSON.stringify({
          patientId: enrollment.patientId,
          serviceEnrollmentId: enrollment.id,
          paymentDatetime: '2026-12-26T10:30',
          amountBdt: Math.round(enrollment.remainingBalancePaisa / 100) + 5000,
          paymentMethod: 'Cash',
          confirmCashImmediately: true,
        }),
      },
      adminAuth,
    );
    assert.equal(overpayRes.status, 409);
    const overpayJson = (await overpayRes.json()) as { error: string };
    assert.match(overpayJson.error, /exceeds remaining verified balance/i);

    // 2. Concurrent cash payments from two different staff accounts produce unique consecutive clinic-wide serials
    const [p1Res, p2Res] = await Promise.all([
      apiFetch(
        '/api/payments',
        {
          method: 'POST',
          body: JSON.stringify({
            patientId: enrollment.patientId,
            serviceEnrollmentId: enrollment.id,
            paymentDatetime: '2026-12-26T10:45',
            amountBdt: 5000,
            paymentMethod: 'Cash',
            confirmCashImmediately: true,
          }),
        },
        adminAuth,
      ),
      apiFetch(
        '/api/payments',
        {
          method: 'POST',
          body: JSON.stringify({
            patientId: enrollment.patientId,
            serviceEnrollmentId: enrollment.id,
            paymentDatetime: '2026-12-26T10:46',
            amountBdt: 4000,
            paymentMethod: 'Cash',
            confirmCashImmediately: false,
          }),
        },
        receptionAuth,
      ),
    ]);
    assert.equal(p1Res.status, 201);
    assert.equal(p2Res.status, 201);
    const p1 = ((await p1Res.json()) as {
      payment: {
        id: string;
        receiptNumber: string;
        amountPaisa: number;
        verificationStatus: string;
        previousBalancePaisa: number;
        remainingBalanceSnapshotPaisa: number;
      };
    }).payment;
    const p2 = ((await p2Res.json()) as {
      payment: {
        id: string;
        receiptNumber: string;
        amountPaisa: number;
        verificationStatus: string;
        previousBalancePaisa: number;
        remainingBalanceSnapshotPaisa: number;
      };
    }).payment;

    const todayYyMmDd = formatDhakaYyMmDd();
    assert.match(p1.receiptNumber, new RegExp(`^LHC-${todayYyMmDd}-\\d{4}-\\d{2,}$`));
    assert.match(p2.receiptNumber, new RegExp(`^LHC-${todayYyMmDd}-\\d{4}-\\d{2,}$`));
    assert.notEqual(p1.receiptNumber, p2.receiptNumber);

    // Pending payment must NOT alter remaining balance
    assert.equal(p2.verificationStatus, 'Pending Verification');
    assert.equal(p2.remainingBalanceSnapshotPaisa, p2.previousBalancePaisa);

    // 3. Receipt payload uses dynamic branding, NO MFS/bKash/Nagad/TrxID fields, starts ORIGINAL
    const rcp1Res = await apiFetch(`/api/payments/${p1.id}/receipt`, {}, adminAuth);
    assert.equal(rcp1Res.status, 200);
    const rcp1 = ((await rcp1Res.json()) as { receipt: Record<string, unknown> }).receipt;
    assert.equal(rcp1.clinicName, 'Chattogram Heart & Vascular Test Clinic');
    assert.equal(rcp1.receiptFooterText, 'Custom receipt footer note.');
    assert.equal(rcp1.isReprint, false);
    assert.equal(rcp1.isReconciled, true);
    assert.equal('externalTrxId' in rcp1, false);
    assert.equal('providerName' in rcp1, false);
    assert.equal('paymentMethod' in rcp1, false);
    assert.equal('maskedSenderAccount' in rcp1, false);

    // 4. First print logs ORIGINAL, second print logs REPRINT — financial data & number untouched
    const pr1 = await apiFetch(
      `/api/payments/${p1.id}/print`,
      { method: 'POST', body: JSON.stringify({ printMode: 'a4-dual' }) },
      adminAuth,
    );
    assert.equal(pr1.status, 200);
    const pr1Json = (await pr1.json()) as { printCount: number; isReprint: boolean; receiptNumber: string };
    assert.equal(pr1Json.printCount, 1);
    assert.equal(pr1Json.isReprint, false);
    assert.equal(pr1Json.receiptNumber, p1.receiptNumber);

    const pr2 = await apiFetch(
      `/api/payments/${p1.id}/print`,
      { method: 'POST', body: JSON.stringify({ printMode: 'a5-single' }) },
      adminAuth,
    );
    assert.equal(pr2.status, 200);
    const pr2Json = (await pr2.json()) as { printCount: number; isReprint: boolean; receiptNumber: string };
    assert.equal(pr2Json.printCount, 2);
    assert.equal(pr2Json.isReprint, true);
    assert.equal(pr2Json.receiptNumber, p1.receiptNumber);

    const rcpAfter = ((await (await apiFetch(`/api/payments/${p1.id}/receipt`, {}, adminAuth)).json()) as {
      receipt: Record<string, unknown>;
    }).receipt;
    assert.equal(rcpAfter.isReprint, true);
    assert.equal(rcpAfter.cashPaidTodayPaisa, p1.amountPaisa);
    assert.equal(rcpAfter.verificationStatus, p1.verificationStatus);

    // 5. Expense Voucher creation with Cash Source & Payee Phone + print does NOT approve status
    const expRes = await apiFetch(
      '/api/expenses',
      {
        method: 'POST',
        body: JSON.stringify({
          expenseDate: '2026-12-26',
          category: 'Office Supplies',
          description: 'Thermal printer paper & clinic stationery',
          amountBdt: 18500,
          paymentMethod: 'Cash',
          cashSource: 'Petty Cash',
          paidTo: 'Chattogram Medical Mart',
          payeePhone: '01812345678',
        }),
      },
      adminAuth,
    );
    assert.equal(expRes.status, 201);
    const exp = ((await expRes.json()) as { expense: { id: string; voucherNumber: string; status: string } }).expense;
    assert.match(exp.voucherNumber, new RegExp(`^VCH-${todayYyMmDd}-\\d{4}-\\d{2,}$`));
    assert.equal(exp.status, 'Pending Approval');

    const vchRes = await apiFetch(`/api/expenses/${exp.id}/voucher`, {}, adminAuth);
    assert.equal(vchRes.status, 200);
    const vch = ((await vchRes.json()) as { voucher: Record<string, unknown> }).voucher;
    assert.equal(vch.clinicName, 'Chattogram Heart & Vascular Test Clinic');
    assert.equal(vch.cashSource, 'Petty Cash');
    assert.equal(vch.payeePhone, '01812345678');
    assert.equal(vch.status, 'Pending Approval');
    assert.equal(vch.approvedByName, null);
    assert.equal(vch.isReprint, false);
    assert.equal(vch.amountInWords, 'Eighteen Thousand Five Hundred Taka Only');

    const vPr1 = await apiFetch(
      `/api/expenses/${exp.id}/print`,
      { method: 'POST', body: JSON.stringify({ printMode: 'a4-dual' }) },
      adminAuth,
    );
    assert.equal(vPr1.status, 200);
    const vchAfter = ((await (await apiFetch(`/api/expenses/${exp.id}/voucher`, {}, adminAuth)).json()) as {
      voucher: Record<string, unknown>;
    }).voucher;
    assert.equal(vchAfter.status, 'Pending Approval', 'Printing a voucher must never alter approval status');
    assert.equal(vchAfter.isReprint, true);
    assert.equal(vchAfter.voucherNumber, exp.voucherNumber);

    // 6. Verify audit logs recorded print/reprint events
    const logs = await repo.withTransaction((tx) => tx.listAuditLogs(200));
    assert.ok(logs.some((l) => l.action === 'RECEIPT_PRINT' && l.recordId === p1.id));
    assert.ok(logs.some((l) => l.action === 'RECEIPT_REPRINT' && l.recordId === p1.id));
    assert.ok(logs.some((l) => l.action === 'VOUCHER_PRINT' && l.recordId === exp.id));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    setRepositoryForTesting(null);
  }
});
