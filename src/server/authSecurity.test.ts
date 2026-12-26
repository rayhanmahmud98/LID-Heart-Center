import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import test from 'node:test';
import { createApiApp } from './app.ts';
import { recoverSuperAdminPassword } from './auth/superAdminRecovery.ts';
import { hashPassword, verifyPassword } from './crypto.ts';
import { buildDemoDataset, buildProductionDataset } from './seed/demoData.ts';
import { setRepositoryForTesting } from './store/index.ts';
import { MemoryPreviewRepository } from './store/memoryStore.ts';
import { canResetUserPassword } from '../shared/rbac.ts';

async function startTestServer() {
  const app = createApiApp({ disableRateLimit: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  async function api(
    path: string,
    init: RequestInit = {},
    opts?: { cookie?: string; csrf?: string },
  ) {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      ...(init.headers as Record<string, string> | undefined),
    };
    if (opts?.cookie) headers['Cookie'] = opts.cookie;
    if (opts?.csrf) headers['X-CSRF-Token'] = opts.csrf;
    const res = await fetch(`${baseUrl}${path}`, { ...init, headers });
    const data = await res.json().catch(() => ({}));
    const setCookies = res.headers.getSetCookie();
    const sessionPair = setCookies
      .map((c) => c.split(';')[0])
      .filter((p) => p.startsWith('lid_session=') || p.startsWith('lid_csrf='));
    return { status: res.status, data, cookie: sessionPair.join('; ') };
  }

  return {
    api,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test('Staff password reset permission matrix enforces strict hierarchy and forbids self-reset', () => {
  const superAdmin = { id: 'u1', role: 'SUPER_ADMIN' as const, isMainAdmin: true, status: 'Active' as const };
  const admin1 = { id: 'u2', role: 'ADMIN' as const, isMainAdmin: false, status: 'Active' as const };
  const admin2 = { id: 'u3', role: 'ADMIN' as const, isMainAdmin: false, status: 'Active' as const };
  const manager = { id: 'u4', role: 'MANAGER' as const, isMainAdmin: false, status: 'Active' as const };
  const employee = { id: 'u5', role: 'EMPLOYEE' as const, isMainAdmin: false, status: 'Active' as const };
  const inactiveAdmin = { id: 'u6', role: 'ADMIN' as const, isMainAdmin: false, status: 'Inactive' as const };

  assert.equal(canResetUserPassword(superAdmin, superAdmin), false);
  assert.equal(canResetUserPassword(superAdmin, admin1), true);
  assert.equal(canResetUserPassword(superAdmin, manager), true);
  assert.equal(canResetUserPassword(superAdmin, employee), true);

  assert.equal(canResetUserPassword(admin1, superAdmin), false);
  assert.equal(canResetUserPassword(admin1, admin1), false);
  assert.equal(canResetUserPassword(admin1, admin2), false);
  assert.equal(canResetUserPassword(admin1, manager), true);
  assert.equal(canResetUserPassword(admin1, employee), true);
  assert.equal(canResetUserPassword(inactiveAdmin, employee), false);

  assert.equal(canResetUserPassword(manager, employee), false);
  assert.equal(canResetUserPassword(employee, manager), false);
});

test('Direct first-run Super Admin setup works without SMTP/OTP, validates input, and permanently locks', async () => {
  const prevMainPass = process.env['MAIN_ADMIN_INITIAL_PASSWORD'];
  delete process.env['MAIN_ADMIN_INITIAL_PASSWORD'];

  const repo = new MemoryPreviewRepository(buildProductionDataset());
  setRepositoryForTesting(repo);

  const srv = await startTestServer();
  try {
    // 1. bootstrap-status no longer exposes smtpConfigured and indicates setup is needed
    const bootstrapBefore = await srv.api('/api/auth/bootstrap-status');
    assert.equal(bootstrapBefore.status, 200);
    assert.equal(bootstrapBefore.data.needsInitialClaim, true);
    assert.equal('smtpConfigured' in bootstrapBefore.data, false);

    // 2. Legacy claim-main-admin endpoint is disabled
    const bypass = await srv.api('/api/auth/claim-main-admin', {
      method: 'POST',
      body: JSON.stringify({ password: 'OwnerPassword123' }),
    });
    assert.equal(bypass.status, 403);

    // 3. Removed OTP & public recovery routes return 404
    const removedPaths = [
      '/api/auth/setup/request-otp',
      '/api/auth/setup/verify-otp',
      '/api/auth/recovery/request-otp',
      '/api/auth/recovery/verify-otp',
      '/api/auth/recovery/reset-password',
    ];
    for (const p of removedPaths) {
      const r = await srv.api(p, { method: 'POST', body: JSON.stringify({ email: 'a@b.com' }) });
      assert.equal(r.status, 404, `Expected 404 for removed route ${p}`);
    }

    // 4. Reject invalid email, weak password, and mismatched confirm password
    const badEmail = await srv.api('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({
        email: 'not-an-email',
        password: 'StrongPassword1',
        confirmPassword: 'StrongPassword1',
      }),
    });
    assert.equal(badEmail.status, 400);

    const weakPass = await srv.api('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({
        email: 'director@myclinic-ctg.com',
        password: 'weak',
        confirmPassword: 'weak',
      }),
    });
    assert.equal(weakPass.status, 400);

    const mismatch = await srv.api('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({
        email: 'director@myclinic-ctg.com',
        password: 'StrongPassword1',
        confirmPassword: 'OtherPassword2',
      }),
    });
    assert.equal(mismatch.status, 400);

    // 5. Direct setup with custom email (normalized lowercase) and optional full name
    const setupRes = await srv.api('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({
        email: '  Director@MyClinic-CTG.com  ',
        name: 'Dr. Clinic Owner',
        password: 'StrongPassword1',
        confirmPassword: 'StrongPassword1',
      }),
    });
    assert.equal(setupRes.status, 200);
    assert.equal(setupRes.data.user.email, 'director@myclinic-ctg.com');
    assert.equal(setupRes.data.user.name, 'Dr. Clinic Owner');
    assert.equal(setupRes.data.user.role, 'SUPER_ADMIN');
    assert.equal(setupRes.data.user.isMainAdmin, true);
    assert.equal(setupRes.data.user.mustChangePassword, false);
    assert.equal('passwordHash' in setupRes.data.user, false);
    assert.ok(setupRes.cookie.includes('lid_session='));

    // Verify stored hash is scrypt (not plaintext) and exactly 1 SUPER_ADMIN exists
    const allUsers = await repo.withTransaction((tx) => tx.listUsers());
    const owners = allUsers.filter((u) => u.role === 'SUPER_ADMIN');
    assert.equal(owners.length, 1);
    assert.ok(owners[0].passwordHash.startsWith('scrypt$'));
    assert.notEqual(owners[0].passwordHash, 'StrongPassword1');
    assert.equal(verifyPassword('StrongPassword1', owners[0].passwordHash), true);

    // Verify audit log recorded registration without leaking password
    const logs = await repo.withTransaction((tx) => tx.listAuditLogs());
    const regLog = logs.find((l) => l.action === 'SUPER_ADMIN_REGISTERED');
    assert.ok(regLog);
    assert.equal(regLog.description.includes('StrongPassword1'), false);

    // 6. Setup is now permanently locked
    const bootstrapAfter = await srv.api('/api/auth/bootstrap-status');
    assert.equal(bootstrapAfter.data.needsInitialClaim, false);

    const secondSetup = await srv.api('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({
        email: 'attacker@evil.com',
        password: 'EvilPassword1',
        confirmPassword: 'EvilPassword1',
      }),
    });
    assert.equal(secondSetup.status, 409);

    const logsAfterBlock = await repo.withTransaction((tx) => tx.listAuditLogs());
    assert.ok(logsAfterBlock.some((l) => l.action === 'SUPER_ADMIN_SETUP_BLOCKED'));

    // 7. Normal login works with the registered credentials and no SMTP config
    const loginRes = await srv.api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'director@myclinic-ctg.com', password: 'StrongPassword1' }),
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.data.user.email, 'director@myclinic-ctg.com');
  } finally {
    setRepositoryForTesting(null);
    if (prevMainPass !== undefined) process.env['MAIN_ADMIN_INITIAL_PASSWORD'] = prevMainPass;
    await srv.close();
  }
});

test('Concurrent first-run Super Admin setup allows exactly one registration', async () => {
  const prevMainPass = process.env['MAIN_ADMIN_INITIAL_PASSWORD'];
  delete process.env['MAIN_ADMIN_INITIAL_PASSWORD'];

  const repo = new MemoryPreviewRepository(buildProductionDataset());
  setRepositoryForTesting(repo);

  const srv = await startTestServer();
  try {
    const [r1, r2] = await Promise.all([
      srv.api('/api/auth/setup', {
        method: 'POST',
        body: JSON.stringify({
          email: 'owner1@clinic.com',
          password: 'StrongPassword1',
          confirmPassword: 'StrongPassword1',
        }),
      }),
      srv.api('/api/auth/setup', {
        method: 'POST',
        body: JSON.stringify({
          email: 'owner2@clinic.com',
          password: 'StrongPassword2',
          confirmPassword: 'StrongPassword2',
        }),
      }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409]);

    const users = await repo.withTransaction((tx) => tx.listUsers());
    assert.equal(users.filter((u) => u.role === 'SUPER_ADMIN').length, 1);
  } finally {
    setRepositoryForTesting(null);
    if (prevMainPass !== undefined) process.env['MAIN_ADMIN_INITIAL_PASSWORD'] = prevMainPass;
    await srv.close();
  }
});

test('Server-side Super Admin recovery enforces integrity checks, revokes sessions, and audits without leaking secrets', async () => {
  // 1. Unclaimed Super Admin cannot be recovered via CLI
  const unclaimedRepo = new MemoryPreviewRepository(buildProductionDataset());
  await assert.rejects(
    () =>
      recoverSuperAdminPassword({
        repo: unclaimedRepo,
        newPassword: 'RecoveredPass1',
        confirmPassword: 'RecoveredPass1',
      }),
    /initial setup/i,
  );

  // 2. Multiple SUPER_ADMIN accounts abort recovery
  const multiDataset = buildDemoDataset();
  const extraOwner = {
    ...multiDataset.users.find((u) => u.role === 'SUPER_ADMIN')!,
    id: 'usr-extra-owner',
    userCode: 'USR-999',
    email: 'rogue-owner@clinic.com',
    passwordHash: hashPassword('RoguePass1'),
  };
  multiDataset.users.find((u) => u.role === 'SUPER_ADMIN')!.passwordHash = hashPassword('OwnerOldPass1');
  multiDataset.users.push(extraOwner);
  await assert.rejects(
    () =>
      recoverSuperAdminPassword({
        repo: new MemoryPreviewRepository(multiDataset),
        newPassword: 'RecoveredPass1',
        confirmPassword: 'RecoveredPass1',
      }),
    /Expected exactly 1 Super Admin/i,
  );

  // 3. Valid single active claimed SUPER_ADMIN recovery
  const dataset = buildDemoDataset();
  const owner = dataset.users.find((u) => u.role === 'SUPER_ADMIN')!;
  owner.passwordHash = hashPassword('OwnerOldPass1');
  owner.mustChangePassword = true;
  dataset.mainAdminClaimed = true;

  const repo = new MemoryPreviewRepository(dataset);
  setRepositoryForTesting(repo);

  const srv = await startTestServer();
  try {
    const loginBefore = await srv.api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: owner.email, password: 'OwnerOldPass1' }),
    });
    assert.equal(loginBefore.status, 200);

    // Rejects weak password and mismatch
    await assert.rejects(
      () =>
        recoverSuperAdminPassword({
          repo,
          newPassword: 'short',
          confirmPassword: 'short',
        }),
      /at least 8/i,
    );
    await assert.rejects(
      () =>
        recoverSuperAdminPassword({
          repo,
          newPassword: 'RecoveredPass1',
          confirmPassword: 'MismatchPass2',
        }),
      /do not match/i,
    );

    // Rejects wrong expectedEmail
    await assert.rejects(
      () =>
        recoverSuperAdminPassword({
          repo,
          expectedEmail: 'wrong@clinic.com',
          newPassword: 'RecoveredPass1',
          confirmPassword: 'RecoveredPass1',
        }),
      /does not match/i,
    );

    // Successful recovery
    const result = await recoverSuperAdminPassword({
      repo,
      expectedEmail: owner.email.toUpperCase(),
      newPassword: 'RecoveredPass9',
      confirmPassword: 'RecoveredPass9',
      reason: 'Owner lost password',
      operatorLabel: 'OPS_CLI',
    });
    assert.equal(result.userId, owner.id);
    assert.equal(result.email, owner.email);
    assert.equal(JSON.stringify(result).includes('RecoveredPass9'), false);

    // Old session is revoked
    const meAfter = await srv.api('/api/auth/me', {}, { cookie: loginBefore.cookie });
    assert.equal(meAfter.status, 401);

    // Old password rejected, new password accepted and mustChangePassword cleared
    const oldLogin = await srv.api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: owner.email, password: 'OwnerOldPass1' }),
    });
    assert.equal(oldLogin.status, 401);

    const newLogin = await srv.api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: owner.email, password: 'RecoveredPass9' }),
    });
    assert.equal(newLogin.status, 200);
    assert.equal(newLogin.data.user.mustChangePassword, false);

    // Immutable audit logs recorded with no plaintext password or hash
    const logs = await repo.withTransaction((tx) => tx.listAuditLogs());
    const recoveryLog = logs.find((l) => l.action === 'SUPER_ADMIN_SERVER_RECOVERY');
    const revokeLog = logs.find((l) => l.action === 'SESSION_REVOKED');
    assert.ok(recoveryLog);
    assert.ok(revokeLog);
    const serializedLogs = JSON.stringify(logs);
    assert.equal(serializedLogs.includes('RecoveredPass9'), false);
    assert.equal(serializedLogs.includes('scrypt$'), false);

    // CLI script rejects passing --password on command line
    const cliReject = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/recover-super-admin.ts', '--password', 'Secret123'],
      { encoding: 'utf8' },
    );
    assert.notEqual(cliReject.status, 0);
    assert.match(`${cliReject.stdout}${cliReject.stderr}`, /--password/i);
  } finally {
    setRepositoryForTesting(null);
    await srv.close();
  }
});

test('Admin staff reset revokes sessions, enforces must_change_password guard, and blocks unauthorized resets', async () => {
  const dataset = buildDemoDataset();
  const owner = dataset.users.find((u) => u.role === 'SUPER_ADMIN')!;
  const admin = dataset.users.find((u) => u.role === 'ADMIN')!;
  const manager = dataset.users.find((u) => u.role === 'MANAGER')!;
  const employee = dataset.users.find((u) => u.role === 'EMPLOYEE')!;
  owner.passwordHash = hashPassword('OwnerPass123');
  admin.passwordHash = hashPassword('AdminPass123');
  manager.passwordHash = hashPassword('ManagerPass123');
  employee.passwordHash = hashPassword('EmployeePass123');
  dataset.mainAdminClaimed = true;

  const repo = new MemoryPreviewRepository(dataset);
  setRepositoryForTesting(repo);

  const srv = await startTestServer();
  try {
    const adminLogin = await srv.api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: admin.email, password: 'AdminPass123' }),
    });
    const empLogin = await srv.api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: employee.email, password: 'EmployeePass123' }),
    });

    // Admin CANNOT reset self
    const selfReset = await srv.api(
      `/api/admin/users/${admin.id}/reset-password`,
      {
        method: 'POST',
        body: JSON.stringify({ newPassword: 'NewAdminPass1', confirmPassword: 'NewAdminPass1' }),
      },
      { cookie: adminLogin.cookie, csrf: adminLogin.data.csrfToken },
    );
    assert.equal(selfReset.status, 403);

    // Admin CANNOT reset Super Admin
    const ownerResetByAdmin = await srv.api(
      `/api/admin/users/${owner.id}/reset-password`,
      {
        method: 'POST',
        body: JSON.stringify({ newPassword: 'NewOwnerPass1', confirmPassword: 'NewOwnerPass1' }),
      },
      { cookie: adminLogin.cookie, csrf: adminLogin.data.csrfToken },
    );
    assert.equal(ownerResetByAdmin.status, 403);

    // Admin resets Employee -> sets mustChangePassword = true & revokes old Employee session
    const resetEmp = await srv.api(
      `/api/admin/users/${employee.id}/reset-password`,
      {
        method: 'POST',
        body: JSON.stringify({ newPassword: 'TempEmpPass1', confirmPassword: 'TempEmpPass1' }),
      },
      { cookie: adminLogin.cookie, csrf: adminLogin.data.csrfToken },
    );
    assert.equal(resetEmp.status, 200);
    assert.equal(resetEmp.data.mustChangePassword, true);

    // Old Employee session is revoked
    const empOldCheck = await srv.api('/api/auth/me', {}, { cookie: empLogin.cookie });
    assert.equal(empOldCheck.status, 401);

    // Employee signs in with temp password -> flagged mustChangePassword = true
    const empTempLogin = await srv.api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: employee.email, password: 'TempEmpPass1' }),
    });
    assert.equal(empTempLogin.status, 200);
    assert.equal(empTempLogin.data.user.mustChangePassword, true);

    // Protected ERP APIs are blocked with 403 MUST_CHANGE_PASSWORD
    const blockedPatients = await srv.api('/api/patients', {}, { cookie: empTempLogin.cookie });
    assert.equal(blockedPatients.status, 403);
    assert.equal(blockedPatients.data.code, 'MUST_CHANGE_PASSWORD');

    // Allowed endpoint /api/auth/me still works
    const allowedMe = await srv.api('/api/auth/me', {}, { cookie: empTempLogin.cookie });
    assert.equal(allowedMe.status, 200);

    // Employee completes password change -> flag cleared & session revoked
    const changed = await srv.api(
      '/api/auth/change-password',
      {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: 'TempEmpPass1',
          newPassword: 'FinalEmpPass2',
          confirmPassword: 'FinalEmpPass2',
        }),
      },
      { cookie: empTempLogin.cookie, csrf: empTempLogin.data.csrfToken },
    );
    assert.equal(changed.status, 200);

    // Employee logs back in with personal password -> full access restored
    const empFinalLogin = await srv.api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: employee.email, password: 'FinalEmpPass2' }),
    });
    assert.equal(empFinalLogin.status, 200);
    assert.equal(empFinalLogin.data.user.mustChangePassword, false);

    const allowedPatients = await srv.api('/api/patients', {}, { cookie: empFinalLogin.cookie });
    assert.equal(allowedPatients.status, 200);

    // Super Admin can reset Admin
    const ownerLogin = await srv.api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: owner.email, password: 'OwnerPass123' }),
    });
    const resetAdmin = await srv.api(
      `/api/admin/users/${admin.id}/reset-password`,
      {
        method: 'POST',
        body: JSON.stringify({ newPassword: 'TempAdminPass2', confirmPassword: 'TempAdminPass2' }),
      },
      { cookie: ownerLogin.cookie, csrf: ownerLogin.data.csrfToken },
    );
    assert.equal(resetAdmin.status, 200);
    assert.equal(resetAdmin.data.mustChangePassword, true);

    // Manager cannot reset Employee
    const mgrLogin = await srv.api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: manager.email, password: 'ManagerPass123' }),
    });
    const mgrReset = await srv.api(
      `/api/admin/users/${employee.id}/reset-password`,
      {
        method: 'POST',
        body: JSON.stringify({ newPassword: 'BlockedPass1', confirmPassword: 'BlockedPass1' }),
      },
      { cookie: mgrLogin.cookie, csrf: mgrLogin.data.csrfToken },
    );
    assert.equal(mgrReset.status, 403);
  } finally {
    setRepositoryForTesting(null);
    await srv.close();
  }
});
