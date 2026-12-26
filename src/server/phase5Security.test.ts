import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Pool, PoolClient } from 'pg';
import { createApiApp } from './app.ts';
import { hashPassword, hashSessionToken } from './crypto.ts';
import { buildDemoDataset } from './seed/demoData.ts';
import { setRepositoryForTesting } from './store/index.ts';
import { MemoryPreviewRepository } from './store/memoryStore.ts';
import { PostgresRepository } from './store/postgresStore.ts';
import { addCalendarDaysIso, getDhakaDateIso } from '../shared/date.ts';

const FIXTURE_PASSWORD = 'TestFixturePassword#2026';
const FIXTURE_PASSWORD_HASH = hashPassword(FIXTURE_PASSWORD);

function createFixtureRepo(): MemoryPreviewRepository {
  const ds = buildDemoDataset();
  ds.users = ds.users.map((u) => ({ ...u, passwordHash: FIXTURE_PASSWORD_HASH }));
  return new MemoryPreviewRepository(ds);
}

function extractCookieJar(res: Response) {
  const rawList = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  const pairs = rawList
    .map((c) => c.split(';')[0]?.trim())
    .filter((p): p is string => Boolean(p && !p.endsWith('=')));
  return {
    rawSetCookies: rawList,
    cookieHeader: pairs.join('; '),
  };
}

test('Phase 5 Auth Security: HttpOnly/SameSite/Partitioned cookies, reload persistence (/me), CSRF enforcement, logout & expiration', async () => {
  const repo = createFixtureRepo();
  setRepositoryForTesting(repo);
  const app = createApiApp({ disableRateLimit: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 1. HTTPS proxy request emits HttpOnly + Secure + SameSite=None + Partitioned, without leaking session token in JSON
    const httpsLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-Proto': 'https',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({ email: 'owner@lidheartcenter.com', password: FIXTURE_PASSWORD }),
    });
    assert.equal(httpsLogin.status, 200);
    const httpsJson = (await httpsLogin.json()) as Record<string, any>;
    assert.equal(httpsJson.token, undefined, 'Raw session token must never be exposed in JSON');
    assert.ok(httpsJson.csrfToken && typeof httpsJson.csrfToken === 'string');

    const httpsCookies = extractCookieJar(httpsLogin);
    const sessionCookieAttr = httpsCookies.rawSetCookies.find((c) => c.startsWith('lid_session='));
    const csrfCookieAttr = httpsCookies.rawSetCookies.find((c) => c.startsWith('lid_csrf='));
    assert.ok(sessionCookieAttr);
    assert.ok(csrfCookieAttr);
    assert.match(sessionCookieAttr, /HttpOnly/i);
    assert.match(sessionCookieAttr, /Secure/i);
    assert.match(sessionCookieAttr, /SameSite=None/i);
    assert.match(sessionCookieAttr, /Partitioned/i);
    assert.ok(!/HttpOnly/i.test(csrfCookieAttr));

    // 2. HTTP localhost login emits HttpOnly; SameSite=Lax and restores session across simulated page reload (/api/auth/me)
    const recUser = await repo.withTransaction((tx) => tx.findUserById('usr-rec-1'));
    assert.ok(recUser);
    const localLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ email: recUser.email, password: FIXTURE_PASSWORD }),
    });
    assert.equal(localLogin.status, 200);
    const localJson = (await localLogin.json()) as Record<string, any>;
    assert.equal(localJson.token, undefined);
    const jar = extractCookieJar(localLogin);
    const localSessionAttr = jar.rawSetCookies.find((c) => c.startsWith('lid_session='));
    assert.ok(localSessionAttr);
    assert.match(localSessionAttr, /HttpOnly/i);
    assert.match(localSessionAttr, /SameSite=Lax/i);

    const coldSession = await fetch(`${baseUrl}/api/auth/session`);
    assert.equal(coldSession.status, 200);
    const coldSessionData = (await coldSession.json()) as Record<string, any>;
    assert.equal(coldSessionData.authenticated, false);
    assert.equal(coldSessionData.user, null);

    const reloadSession = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { Cookie: jar.cookieHeader, 'X-Requested-With': 'XMLHttpRequest' },
    });
    assert.equal(reloadSession.status, 200);
    const reloadSessionData = (await reloadSession.json()) as Record<string, any>;
    assert.equal(reloadSessionData.authenticated, true);
    assert.equal(reloadSessionData.user.id, 'usr-rec-1');
    assert.equal(reloadSessionData.csrfToken, localJson.csrfToken);

    const reloadMe = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: jar.cookieHeader, 'X-Requested-With': 'XMLHttpRequest' },
    });
    assert.equal(reloadMe.status, 200);
    const reloadMeData = (await reloadMe.json()) as Record<string, any>;
    assert.equal(reloadMeData.user.id, 'usr-rec-1');
    assert.equal(reloadMeData.csrfToken, localJson.csrfToken);

    // 3. CSRF blocks cookie-authenticated mutation missing X-CSRF-Token, missing X-Requested-With, or mismatched Origin
    const noCsrfRes = await fetch(`${baseUrl}/api/patients`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: jar.cookieHeader,
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({}),
    });
    assert.equal(noCsrfRes.status, 403);

    const badOriginRes = await fetch(`${baseUrl}/api/patients`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: jar.cookieHeader,
        'X-Requested-With': 'XMLHttpRequest',
        'X-CSRF-Token': localJson.csrfToken,
        Origin: 'https://evil.example.test',
      },
      body: JSON.stringify({}),
    });
    assert.equal(badOriginRes.status, 403);

    const noXhrRes = await fetch(`${baseUrl}/api/patients`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: jar.cookieHeader,
        'X-CSRF-Token': localJson.csrfToken,
      },
      body: JSON.stringify({}),
    });
    assert.equal(noXhrRes.status, 403);

    // Verify CSRF rejections generated ACCESS_DENIED audit logs
    const mainMeAud = await fetch(`${baseUrl}/api/audit-logs?action=ACCESS_DENIED`, {
      headers: { Cookie: httpsCookies.cookieHeader },
    });
    assert.equal(mainMeAud.status, 200);
    const audJson = (await mainMeAud.json()) as { logs: Array<Record<string, any>> };
    assert.ok(audJson.logs.some((l) => l.recordType === 'CsrfToken'));
    assert.ok(audJson.logs.some((l) => l.recordType === 'CsrfOrigin'));

    // 4. Logout revokes server session and expires cookies
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        Cookie: jar.cookieHeader,
        'X-Requested-With': 'XMLHttpRequest',
        'X-CSRF-Token': localJson.csrfToken,
      },
    });
    assert.equal(logoutRes.status, 200);
    const logoutCookies = logoutRes.headers.getSetCookie();
    assert.ok(logoutCookies.some((c) => c.startsWith('lid_session=;') && /Max-Age=0/i.test(c)));

    const meAfterLogout = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: jar.cookieHeader },
    });
    assert.equal(meAfterLogout.status, 401);

    // 5. Expired session returns 401 and clears cookie
    const expiredRaw = 'expired-test-token-12345';
    await repo.createSession({
      id: 'ses-expired-test',
      userId: 'usr-rec-1',
      tokenHash: hashSessionToken(expiredRaw),
      ipAddress: '127.0.0.1',
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      revokedAt: null,
      createdAt: new Date(Date.now() - 120_000).toISOString(),
    });
    const expiredRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: `lid_session=${expiredRaw}` },
    });
    assert.equal(expiredRes.status, 401);
    assert.ok(expiredRes.headers.getSetCookie().some((c) => c.startsWith('lid_session=;') && /Max-Age=0/i.test(c)));
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    setRepositoryForTesting(null);
  }
});

test('Phase 5 RBAC Least-Privilege & Clinical/CRM Bug-Fix Verification', async () => {
  const repo = createFixtureRepo();
  setRepositoryForTesting(repo);
  const app = createApiApp({ disableRateLimit: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const signIn = async (userId: string) => {
      const target = await repo.withTransaction((tx) => tx.findUserById(userId));
      assert.ok(target);
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ email: target.email, password: FIXTURE_PASSWORD }),
      });
      assert.equal(res.status, 200);
      const data = (await res.json()) as Record<string, any>;
      return { ...extractCookieJar(res), csrfToken: String(data.csrfToken) };
    };

    const call = async (
      route: string,
      opts: RequestInit,
      sess: { cookieHeader: string; csrfToken: string },
    ) => {
      const headers = new Headers(opts.headers);
      headers.set('X-Requested-With', 'XMLHttpRequest');
      headers.set('Cookie', sess.cookieHeader);
      if (opts.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
      const m = (opts.method ?? 'GET').toUpperCase();
      if (m !== 'GET' && m !== 'HEAD') headers.set('X-CSRF-Token', sess.csrfToken);
      const res = await fetch(`${baseUrl}${route}`, { ...opts, headers });
      return { status: res.status, data: (await res.json()) as Record<string, any> };
    };

    const superSess = await signIn('usr-main-1');
    const mgrSess = await signIn('usr-mgr-1');

    // Find doctor user or create a clinical Doctor EMPLOYEE without payments.view / expenses.view / audit.view
    const docUserRes = await call(
      '/api/admin/users',
      {
        method: 'POST',
        body: JSON.stringify({
          name: 'Dr. Clinical Only',
          email: 'doctor.clinical@lidheartcenter.com',
          phone: '01755112233',
          role: 'EMPLOYEE',
          permissions: [
            'dashboard.view',
            'patients.view',
            'eecp.view',
            'detox.view',
            'diet.view',
            'appointments.view',
            'doctors.view',
            'cabins.view',
          ],
          password: 'DoctorClinical#2026',
        }),
      },
      superSess,
    );
    assert.equal(docUserRes.status, 201);

    const docLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ email: 'doctor.clinical@lidheartcenter.com', password: 'DoctorClinical#2026' }),
    });
    assert.equal(docLogin.status, 200);
    const docLoginJson = (await docLogin.json()) as Record<string, any>;
    const docSess = { ...extractCookieJar(docLogin), csrfToken: String(docLoginJson.csrfToken) };

    // 1. Clinical Doctor does NOT receive financial/expense/seminar KPIs or Patient financial/audit fields
    const docDash = await call('/api/dashboard', {}, docSess);
    assert.equal(docDash.status, 200);
    assert.equal(docDash.data.kpis.todaysVerifiedCollectionsPaisa, null);
    assert.equal(docDash.data.kpis.monthlyExpensesPaisa, null);
    assert.equal(docDash.data.kpis.netOperatingCashPaisa, null);
    assert.equal(docDash.data.kpis.seminarRegistrations, null);
    assert.deepEqual(docDash.data.widgets.recentPayments, []);
    assert.deepEqual(docDash.data.widgets.recentExpenses, []);
    assert.deepEqual(docDash.data.widgets.recentSeminarLeads, []);
    assert.ok(docDash.data.kpis.totalPatients >= 1);

    const docPatients = await call('/api/patients', {}, docSess);
    assert.equal(docPatients.status, 200);
    assert.ok(docPatients.data.patients.length >= 1);
    assert.equal(docPatients.data.patients[0].verifiedPaidPaisa, null);
    assert.equal(docPatients.data.patients[0].remainingBalancePaisa, null);

    const docProfile = await call('/api/patients/pat-1/profile', {}, docSess);
    assert.equal(docProfile.status, 200);
    assert.equal(docProfile.data.financialSummary, null);
    assert.deepEqual(docProfile.data.payments, []);
    assert.deepEqual(docProfile.data.installments, []);
    assert.deepEqual(docProfile.data.refunds, []);
    assert.deepEqual(docProfile.data.activityHistory, []);
    assert.equal(docProfile.data.sourceLead, null);

    // Direct access to restricted financial & governance endpoints blocked 403
    for (const blockedPath of [
      '/api/payments',
      '/api/expenses',
      '/api/reports',
      '/api/audit-logs',
      '/api/admin/users',
      '/api/settings',
    ]) {
      const blocked = await call(blockedPath, {}, docSess);
      assert.equal(blocked.status, 403, `Expected 403 for ${blockedPath}`);
    }

    // 2. DietDailyLog PATCH updates logDate properly
    const today = getDhakaDateIso(0);
    const nextDay = addCalendarDaysIso(today, 1);
    const dietCardsRes = await call('/api/diet-cards', {}, superSess);
    assert.equal(dietCardsRes.status, 200);
    let targetCard = dietCardsRes.data.dietCards[0];
    if (!targetCard) {
      const createCardRes = await call(
        '/api/diet-cards',
        {
          method: 'POST',
          body: JSON.stringify({
            patientId: 'pat-1',
            assignedDoctorId: 'doc-stf-2',
            title: 'Phase 5 Cardiac Nutrition Plan',
            startDate: addCalendarDaysIso(today, -5),
            reviewDate: addCalendarDaysIso(today, 25),
            breakfast: 'Oats and boiled egg whites',
            lunch: 'Steamed fish with vegetables',
            dinner: 'Clear soup and salad',
            packageFeeBdt: 3000,
          }),
        },
        mgrSess,
      );
      assert.equal(createCardRes.status, 201);
      targetCard = createCardRes.data.dietCard;
    }
    assert.ok(targetCard);

    const createLogRes = await call(
      `/api/diet-cards/${targetCard.id}/logs`,
      {
        method: 'POST',
        body: JSON.stringify({
          logDate: addCalendarDaysIso(today, -3),
          adherenceStatus: 'Followed',
          weightKg: 71.2,
          notes: 'Initial phase 5 log',
        }),
      },
      mgrSess,
    );
    assert.equal(createLogRes.status, 201);
    const createdLogId = createLogRes.data.log.id as string;

    const patchDateRes = await call(
      `/api/diet-cards/logs/${createdLogId}`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          logDate: nextDay,
          adherenceStatus: 'Partial',
        }),
      },
      mgrSess,
    );
    assert.equal(patchDateRes.status, 200);
    assert.equal(patchDateRes.data.log.logDate, nextDay);
    assert.equal(patchDateRes.data.log.adherenceStatus, 'Partial');

    // 3. EECP session PATCH rejects nonexistent machineId
    const eecpRes = await call('/api/eecp', {}, superSess);
    const nonCompletedSes =
      eecpRes.data.sessions.find((s: any) => s.status !== 'Completed') ?? eecpRes.data.sessions[0];
    assert.ok(nonCompletedSes);
    const badMachinePatch = await call(
      `/api/eecp/sessions/${nonCompletedSes.id}`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          machineId: 'mch-nonexistent-999',
          correctionReason: 'Valid reason length check',
        }),
      },
      superSess,
    );
    assert.equal(badMachinePatch.status, 400);
    assert.match(badMachinePatch.data.error, /machine not found/i);

    // 4. Seminar conversion resolves Doctor catalog ID into assignedDoctorRecordId & assignedDoctorId
    const semRes = await call('/api/seminars', {}, mgrSess);
    const unconvertedReg = semRes.data.registrations.find(
      (r: any) => r.leadStatus !== 'Converted to Patient',
    );
    assert.ok(unconvertedReg);
    const convertRes = await call(
      `/api/seminars/registrations/${unconvertedReg.id}/convert`,
      {
        method: 'POST',
        body: JSON.stringify({
          assignedDoctorId: 'doc-stf-2',
          address: 'GEC Circle, Chattogram',
          emergencyContact: '01811223344',
        }),
      },
      mgrSess,
    );
    assert.equal(convertRes.status, 201);
    assert.equal(convertRes.data.patient.assignedDoctorRecordId, 'doc-stf-2');
    assert.equal(convertRes.data.patient.assignedDoctorId, 'stf-2');
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    setRepositoryForTesting(null);
  }
});

test('Phase 5 Static Security & PostgreSQL Repository SQL Parameter Parity Checks', async () => {
  // 1. Verify no browser localStorage / sessionStorage token usage in client code
  const clientFiles = [
    'src/lib/api.ts',
    'src/context/AuthContext.tsx',
    'src/App.tsx',
    'src/components/AppShell.tsx',
  ];
  for (const rel of clientFiles) {
    const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
    assert.ok(!/localStorage\./.test(content), `${rel} must not use localStorage`);
    assert.ok(!/sessionStorage\./.test(content), `${rel} must not use sessionStorage`);
  }

  // 2. Verify PostgresRepository updated SQL statements emit exact bound parameters via mock Pool
  const queries: Array<{ sql: string; params: unknown[] | undefined }> = [];
  const mockClient = {
    query: async (sql: string, params?: unknown[]) => {
      queries.push({ sql, params });
      if (sql.includes('SELECT * FROM clinic_settings')) {
        return {
          rows: [
            {
              id: 1,
              clinic_name: 'LID Heart Center',
              address: 'Chattogram',
              phone: '+880',
              email: 'info@lidheartcenter.com',
              operating_hours_start: '09:00',
              operating_hours_end: '21:00',
              appointment_duration_minutes: 60,
              patient_id_prefix: 'LHC-P',
              receipt_prefix: 'LHC-R',
              default_package_fee_paisa: 7000000,
              max_sessions_per_package: 36,
              default_session_durations: { session1: 20, session2: 40, session3Plus: 60 },
              payment_deadline_days: 45,
              free_consultation_days: 30,
              session_timeout_minutes: 480,
              enforce_duplicate_trx_id_check: true,
              require_follow_up_reminder_alerts: true,
              backup_retention_days: 365,
              environment_mode: 'production',
            },
          ],
        };
      }
      if (sql.includes('SELECT count(*)::int')) return { rows: [{ cnt: 1 }] };
      return { rows: [] };
    },
    release: () => undefined,
  } as unknown as PoolClient;

  const mockPool = {
    connect: async () => mockClient,
    query: async (sql: string, params?: unknown[]) => mockClient.query(sql, params),
  } as unknown as Pool;

  const pgRepo = new PostgresRepository(mockPool);
  // Mark initialized for isolated SQL unit verification without full seed DDL replay
  (pgRepo as unknown as { initialized: boolean }).initialized = true;

  await pgRepo.withTransaction(async (tx) => {
    await tx.updateSession({
      id: 'ses-1',
      sessionCode: 'SES-0001',
      treatmentId: 'trt-1',
      patientId: 'pat-1',
      sessionNumber: 1,
      protocolVersion: 2,
      expectedDurationMinutes: 20,
      sessionDate: '2026-12-16',
      startTime: '09:00',
      endTime: '09:20',
      machineId: 'mch-1',
      machineName: 'EECP-01',
      preBp: '120/80',
      postBp: '118/78',
      prePulse: 72,
      postPulse: 70,
      dsRatio: '1.2',
      operatorId: 'stf-1',
      operatorName: 'Op',
      doctorId: 'stf-2',
      doctorRecordId: 'doc-stf-2',
      doctorName: 'Dr',
      notes: '',
      status: 'Completed',
      appointmentId: null,
      createdAt: '2026-12-16T00:00:00Z',
      updatedAt: '2026-12-16T00:00:00Z',
    });

    await tx.updateDietCard({
      id: 'dc-1',
      cardCode: 'DC-001',
      enrollmentId: 'enr-1',
      patientId: 'pat-1',
      assignedDoctorId: 'doc-stf-2',
      title: 'Cardiac Care Diet',
      startDate: '2026-12-16',
      reviewDate: '2026-12-23',
      endDate: null,
      mealPlan: { breakfast: 'Oats' },
      dietaryRestrictions: 'Low salt',
      clinicalGoals: 'Control BP',
      status: 'Active',
      notes: '',
      createdAt: '2026-12-16T00:00:00Z',
      updatedAt: '2026-12-16T00:00:00Z',
    });

    await tx.updateDietDailyLog({
      id: 'dl-1',
      dietCardId: 'dc-1',
      enrollmentId: 'enr-1',
      patientId: 'pat-1',
      logDate: '2026-12-16',
      adherenceStatus: 'Followed',
      mealsSummary: { notes: 'OK' },
      weightKgTenths: 710,
      bpReading: '120/80',
      symptomsNotes: '',
      notes: '',
      recordedById: 'usr-1',
      recordedByName: 'Staff',
      createdAt: '2026-12-16T00:00:00Z',
      updatedAt: '2026-12-16T00:00:00Z',
    });

    await tx.listBackups();
  });

  const updSessionQ = queries.find((q) => q.sql.startsWith('UPDATE eecp_sessions SET'));
  assert.ok(updSessionQ);
  assert.match(updSessionQ.sql, /protocol_version=\$16/);
  assert.match(updSessionQ.sql, /expected_duration_minutes=\$17/);
  assert.match(updSessionQ.sql, /doctor_record_id=\$18/);
  assert.equal(updSessionQ.params?.length, 18);

  const updDietCardQ = queries.find((q) => q.sql.startsWith('UPDATE diet_cards SET'));
  assert.ok(updDietCardQ);
  assert.match(updDietCardQ.sql, /start_date=\$11/);
  assert.equal(updDietCardQ.params?.length, 11);

  const updDietLogQ = queries.find((q) => q.sql.startsWith('UPDATE diet_daily_logs SET'));
  assert.ok(updDietLogQ);
  assert.match(updDietLogQ.sql, /log_date=\$8/);
  assert.equal(updDietLogQ.params?.length, 8);

  const listBackupsQ = queries.find((q) => q.sql.includes('FROM backups ORDER BY'));
  assert.ok(listBackupsQ);
  assert.ok(!listBackupsQ.sql.includes('SELECT *'), 'listBackups must not select snapshot_data blob');
});
