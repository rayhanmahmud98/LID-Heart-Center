import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { createApiApp } from './app.ts';
import { recoverSuperAdminPassword } from './auth/superAdminRecovery.ts';
import { hashPassword } from './crypto.ts';
import { buildDemoDataset, buildProductionDataset } from './seed/demoData.ts';
import { setRepositoryForTesting } from './store/index.ts';
import { MemoryPreviewRepository } from './store/memoryStore.ts';
import { getDefaultPermissionsForRole, SUPER_ADMIN_ONLY_PERMISSIONS } from '../shared/rbac.ts';

async function startTestServer() {
  const app = createApiApp({ disableRateLimit: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  async function api(
    routePath: string,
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
    const res = await fetch(`${baseUrl}${routePath}`, { ...init, headers });
    const data = await res.json().catch(() => ({}));
    const setCookies = res.headers.getSetCookie();
    const sessionPair = setCookies
      .map((c) => c.split(';')[0])
      .filter((p) => p.startsWith('lid_session=') || p.startsWith('lid_csrf='));
    const cookie = sessionPair.join('; ');
    const csrfMatch = cookie.match(/lid_csrf=([^;]+)/);
    return {
      status: res.status,
      data,
      cookie,
      csrf: csrfMatch ? csrfMatch[1] : undefined,
      permissionVersionHeader: res.headers.get('x-permission-version'),
    };
  }

  return {
    api,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function makeSeededRepo() {
  const dataset = buildDemoDataset();
  const primary = dataset.users.find((u) => u.isMainAdmin)!;
  const admin = dataset.users.find((u) => u.role === 'ADMIN')!;
  const manager = dataset.users.find((u) => u.role === 'MANAGER')!;
  const employee = dataset.users.find((u) => u.role === 'EMPLOYEE')!;

  primary.passwordHash = hashPassword('OwnerPass123!');
  primary.mustChangePassword = false;
  primary.permissionVersion = 1;
  admin.passwordHash = hashPassword('AdminPass123!');
  admin.mustChangePassword = false;
  admin.permissionVersion = 1;
  manager.passwordHash = hashPassword('ManagerPass123!');
  manager.mustChangePassword = false;
  manager.permissionVersion = 1;
  employee.passwordHash = hashPassword('EmployeePass123!');
  employee.mustChangePassword = false;
  employee.permissionVersion = 1;
  dataset.mainAdminClaimed = true;

  const repo = new MemoryPreviewRepository(dataset);
  return { repo, dataset, primary, admin, manager, employee };
}

test('Part A: Primary Super Admin granting and revoking owner-catalog permissions enforces immediately on SAME active Admin session', async () => {
  const { repo, primary, admin } = makeSeededRepo();
  setRepositoryForTesting(repo);
  const srv = await startTestServer();
  try {
    const ownerLogin = await srv.api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: primary.email, password: 'OwnerPass123!' }),
    });
    assert.equal(ownerLogin.status, 200);

    const adminLogin = await srv.api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: admin.email, password: 'AdminPass123!' }),
    });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.data.user.permissionVersion, 1);

    // Before grant: Admin gets 403 on all owner-catalog endpoints
    const preCabin = await srv.api(
      '/api/cabins',
      { method: 'POST', body: JSON.stringify({ cabinNumber: 'C-901', cabinName: 'Test Cabin', cabinType: 'General', status: 'Available' }) },
      { cookie: adminLogin.cookie, csrf: adminLogin.csrf },
    );
    assert.equal(preCabin.status, 403);
    const preDoc = await srv.api(
      '/api/doctors',
      { method: 'POST', body: JSON.stringify({ name: 'Dr. RBAC Test', phone: '01711998877', specialization: 'Cardiology', consultationFeeBdt: 1200, renewalFeeBdt: 600 }) },
      { cookie: adminLogin.cookie, csrf: adminLogin.csrf },
    );
    assert.equal(preDoc.status, 403);
    const preCat = await srv.api(
      '/api/expense-categories',
      { method: 'POST', body: JSON.stringify({ name: 'RBAC Test Category', description: 'Test', status: 'Active' }) },
      { cookie: adminLogin.cookie, csrf: adminLogin.csrf },
    );
    assert.equal(preCat.status, 403);
    const preMachine = await srv.api(
      '/api/eecp/machines',
      { method: 'POST', body: JSON.stringify({ code: 'EECP-RBAC-1', name: 'RBAC Bed', room: 'R1', status: 'Available' }) },
      { cookie: adminLogin.cookie, csrf: adminLogin.csrf },
    );
    assert.equal(preMachine.status, 403);

    // Unknown permission key is rejected with 400 (never silently dropped)
    const badPerm = await srv.api(
      `/api/admin/users/${admin.id}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ permissions: [...admin.permissions, 'nonexistent.fake_perm'] }),
      },
      { cookie: ownerLogin.cookie, csrf: ownerLogin.csrf },
    );
    assert.equal(badPerm.status, 400);

    // Primary grants all 5 owner-catalog permissions to Admin
    const grantedPerms = Array.from(new Set([...admin.permissions, ...SUPER_ADMIN_ONLY_PERMISSIONS]));
    const grantRes = await srv.api(
      `/api/admin/users/${admin.id}`,
      { method: 'PATCH', body: JSON.stringify({ permissions: grantedPerms }) },
      { cookie: ownerLogin.cookie, csrf: ownerLogin.csrf },
    );
    assert.equal(grantRes.status, 200);
    assert.equal(grantRes.data.user.permissionVersion, 2);
    for (const key of SUPER_ADMIN_ONLY_PERMISSIONS) {
      assert.ok(grantRes.data.user.permissions.includes(key), `Expected ${key} persisted on Admin`);
    }

    // Verify SAME active Admin session gets X-Permission-Version: 2 and immediate 201 access
    const sessCheck = await srv.api('/api/auth/session', { method: 'GET' }, { cookie: adminLogin.cookie });
    assert.equal(sessCheck.status, 200);
    assert.equal(sessCheck.permissionVersionHeader, '2');
    assert.equal(sessCheck.data.user.permissionVersion, 2);

    const postCabin = await srv.api(
      '/api/cabins',
      { method: 'POST', body: JSON.stringify({ cabinNumber: 'C-901', cabinName: 'Test Cabin', cabinType: 'General', status: 'Available' }) },
      { cookie: adminLogin.cookie, csrf: adminLogin.csrf },
    );
    assert.equal(postCabin.status, 201);

    const postDoc = await srv.api(
      '/api/doctors',
      { method: 'POST', body: JSON.stringify({ name: 'Dr. RBAC Test', phone: '01711998877', specialization: 'Cardiology', consultationFeeBdt: 1200, renewalFeeBdt: 600 }) },
      { cookie: adminLogin.cookie, csrf: adminLogin.csrf },
    );
    assert.equal(postDoc.status, 201);

    const postCat = await srv.api(
      '/api/expense-categories',
      { method: 'POST', body: JSON.stringify({ name: 'RBAC Test Category', description: 'Test', status: 'Active' }) },
      { cookie: adminLogin.cookie, csrf: adminLogin.csrf },
    );
    assert.equal(postCat.status, 201);

    const postMachine = await srv.api(
      '/api/eecp/machines',
      { method: 'POST', body: JSON.stringify({ code: 'EECP-RBAC-1', name: 'RBAC Bed', room: 'R1', status: 'Available' }) },
      { cookie: adminLogin.cookie, csrf: adminLogin.csrf },
    );
    assert.equal(postMachine.status, 201);

    // Verify audit log captured addedPermissions and permissionVersion
    const audits = await repo.withTransaction((tx) => tx.listAuditLogs());
    const permAudit = audits.find((a) => a.action === 'USER_PERMISSIONS_UPDATE' && a.recordId === admin.id);
    assert.ok(permAudit, 'Expected USER_PERMISSIONS_UPDATE audit log entry');
    const afterObj = (permAudit.newValues ?? {}) as { permissionVersion?: number; addedPermissions?: string[] };
    assert.equal(afterObj.permissionVersion, 2);
    for (const key of SUPER_ADMIN_ONLY_PERMISSIONS) {
      assert.ok(afterObj.addedPermissions?.includes(key), `Audit diff missing added ${key}`);
    }

    // Revoke owner-catalog permissions + test expenses.edit & reports.export stay revoked
    const revokedPerms = admin.permissions.filter((p) => p !== 'expenses.edit' && p !== 'reports.export');
    if (!revokedPerms.includes('expenses.create')) revokedPerms.push('expenses.create');
    if (!revokedPerms.includes('reports.view')) revokedPerms.push('reports.view');

    const revokeRes = await srv.api(
      `/api/admin/users/${admin.id}`,
      { method: 'PATCH', body: JSON.stringify({ permissions: revokedPerms }) },
      { cookie: ownerLogin.cookie, csrf: ownerLogin.csrf },
    );
    assert.equal(revokeRes.status, 200);
    assert.equal(revokeRes.data.user.permissionVersion, 3);
    assert.equal(revokeRes.data.user.permissions.includes('expenses.edit'), false);
    assert.equal(revokeRes.data.user.permissions.includes('reports.export'), false);
    assert.equal(revokeRes.data.user.permissions.includes('expenses.create'), true);
    assert.equal(revokeRes.data.user.permissions.includes('reports.view'), true);

    // SAME active Admin session immediately receives 403 after revoke
    const afterRevokeCabin = await srv.api(
      '/api/cabins',
      { method: 'POST', body: JSON.stringify({ cabinNumber: 'C-902', cabinName: 'Blocked Cabin', cabinType: 'General', status: 'Available' }) },
      { cookie: adminLogin.cookie, csrf: adminLogin.csrf },
    );
    assert.equal(afterRevokeCabin.status, 403);
    assert.equal(afterRevokeCabin.permissionVersionHeader, '3');

    // Audit diff records removedPermissions
    const auditsAfter = await repo.withTransaction((tx) => tx.listAuditLogs());
    const revokeAudit = auditsAfter.find(
      (a) =>
        a.action === 'USER_PERMISSIONS_UPDATE' &&
        a.recordId === admin.id &&
        (a.newValues as { permissionVersion?: number } | null)?.permissionVersion === 3,
    );
    assert.ok(revokeAudit, 'Expected revocation USER_PERMISSIONS_UPDATE audit');
    const revokeAfter = (revokeAudit.newValues ?? {}) as { removedPermissions?: string[] };
    assert.ok(revokeAfter.removedPermissions?.includes('cabins.manage'));

    // Self-modification blocked for Admin
    const selfEdit = await srv.api(
      `/api/admin/users/${admin.id}`,
      { method: 'PATCH', body: JSON.stringify({ permissions: ['patients.view'] }) },
      { cookie: adminLogin.cookie, csrf: adminLogin.csrf },
    );
    assert.equal(selfEdit.status, 403);
  } finally {
    await srv.close();
    setRepositoryForTesting(null);
  }
});

test('Part B: Multi-Super-Admin hierarchy enforces Primary vs Secondary boundaries, delta-safe edits, password reset, and deactivation/reactivation', async () => {
  const { repo, primary, admin, employee } = makeSeededRepo();
  setRepositoryForTesting(repo);
  const srv = await startTestServer();
  try {
    const ownerLogin = await srv.api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: primary.email, password: 'OwnerPass123!' }),
    });
    assert.equal(ownerLogin.status, 200);

    const adminLogin = await srv.api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: admin.email, password: 'AdminPass123!' }),
    });
    assert.equal(adminLogin.status, 200);

    // Admin CANNOT create a Secondary Super Admin
    const adminCreateSa = await srv.api(
      '/api/admin/super-admins',
      {
        method: 'POST',
        body: JSON.stringify({
          name: 'Blocked SA',
          email: 'blocked-sa@lidheartcenter.com',
          phone: '01722000011',
          password: 'StrongPassword1!',
          confirmPassword: 'StrongPassword1!',
        }),
      },
      { cookie: adminLogin.cookie, csrf: adminLogin.csrf },
    );
    assert.equal(adminCreateSa.status, 403);

    // Primary creates Secondary Super Admin #1
    const createSa1 = await srv.api(
      '/api/admin/super-admins',
      {
        method: 'POST',
        body: JSON.stringify({
          name: 'Secondary Owner One',
          email: 'secondary1@lidheartcenter.com',
          phone: '01722000011',
          password: 'StrongPassword1!',
          confirmPassword: 'StrongPassword1!',
        }),
      },
      { cookie: ownerLogin.cookie, csrf: ownerLogin.csrf },
    );
    assert.equal(createSa1.status, 201);
    const sa1 = createSa1.data.user;
    assert.equal(sa1.role, 'SUPER_ADMIN');
    assert.equal(sa1.isMainAdmin, false);

    // Primary creates Secondary Super Admin #2
    const createSa2 = await srv.api(
      '/api/admin/super-admins',
      {
        method: 'POST',
        body: JSON.stringify({
          name: 'Secondary Owner Two',
          email: 'secondary2@lidheartcenter.com',
          phone: '01722000012',
          password: 'StrongPassword2!',
          confirmPassword: 'StrongPassword2!',
        }),
      },
      { cookie: ownerLogin.cookie, csrf: ownerLogin.csrf },
    );
    assert.equal(createSa2.status, 201);
    const sa2 = createSa2.data.user;

    // Secondary #1 signs in
    const sa1Login = await srv.api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: sa1.email, password: 'StrongPassword1!' }),
    });
    assert.equal(sa1Login.status, 200);

    // Secondary #1 CANNOT create another Super Admin
    const sa1CreatePeer = await srv.api(
      '/api/admin/super-admins',
      {
        method: 'POST',
        body: JSON.stringify({
          name: 'Unauthorized SA',
          email: 'unauth@lidheartcenter.com',
          phone: '01722000013',
          password: 'StrongPassword3!',
          confirmPassword: 'StrongPassword3!',
        }),
      },
      { cookie: sa1Login.cookie, csrf: sa1Login.csrf },
    );
    assert.equal(sa1CreatePeer.status, 403);

    // Secondary #1 CANNOT modify/deactivate/reset Primary or peer Secondary #2 or self
    assert.equal(
      (await srv.api(`/api/admin/super-admins/${primary.id}/deactivate`, { method: 'PATCH', body: JSON.stringify({ reason: 'Attack' }) }, { cookie: sa1Login.cookie, csrf: sa1Login.csrf })).status,
      403,
    );
    assert.equal(
      (await srv.api(`/api/admin/super-admins/${sa2.id}/deactivate`, { method: 'PATCH', body: JSON.stringify({ reason: 'Attack' }) }, { cookie: sa1Login.cookie, csrf: sa1Login.csrf })).status,
      403,
    );
    assert.equal(
      (await srv.api(`/api/admin/users/${sa2.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'Inactive' }) }, { cookie: sa1Login.cookie, csrf: sa1Login.csrf })).status,
      403,
    );
    assert.equal(
      (await srv.api(`/api/admin/users/${sa2.id}/reset-password`, { method: 'POST', body: JSON.stringify({ newPassword: 'NewStrongPass9!' }) }, { cookie: sa1Login.cookie, csrf: sa1Login.csrf })).status,
      403,
    );
    assert.equal(
      (await srv.api(`/api/admin/users/${primary.id}/reset-password`, { method: 'POST', body: JSON.stringify({ newPassword: 'NewStrongPass9!' }) }, { cookie: sa1Login.cookie, csrf: sa1Login.csrf })).status,
      403,
    );
    assert.equal(
      (await srv.api(`/api/admin/users/${sa1.id}`, { method: 'PATCH', body: JSON.stringify({ permissions: ['patients.view'] }) }, { cookie: sa1Login.cookie, csrf: sa1Login.csrf })).status,
      403,
    );

    // Primary grants 'cabins.manage' to Admin, then Secondary edits an operational permission on Admin
    // Delta-safe check: Secondary MUST be allowed to keep existing 'cabins.manage' unchanged while toggling operational perms
    const adminWithCabin = [...admin.permissions, 'cabins.manage'];
    const ownerGrant = await srv.api(
      `/api/admin/users/${admin.id}`,
      { method: 'PATCH', body: JSON.stringify({ permissions: adminWithCabin }) },
      { cookie: ownerLogin.cookie, csrf: ownerLogin.csrf },
    );
    assert.equal(ownerGrant.status, 200);

    const saDeltaOk = await srv.api(
      `/api/admin/users/${admin.id}`,
      { method: 'PATCH', body: JSON.stringify({ permissions: [...adminWithCabin, 'reports.export'] }) },
      { cookie: sa1Login.cookie, csrf: sa1Login.csrf },
    );
    assert.equal(saDeltaOk.status, 200);

    // Secondary CANNOT grant a new owner-catalog permission ('doctors.manage')
    const saGrantOwner = await srv.api(
      `/api/admin/users/${employee.id}`,
      { method: 'PATCH', body: JSON.stringify({ permissions: [...employee.permissions, 'doctors.manage'] }) },
      { cookie: sa1Login.cookie, csrf: sa1Login.csrf },
    );
    assert.equal(saGrantOwner.status, 403);

    // Secondary CANNOT revoke an existing owner-catalog permission ('cabins.manage')
    const saRevokeOwner = await srv.api(
      `/api/admin/users/${admin.id}`,
      { method: 'PATCH', body: JSON.stringify({ permissions: admin.permissions }) },
      { cookie: sa1Login.cookie, csrf: sa1Login.csrf },
    );
    assert.equal(saRevokeOwner.status, 403);

    // Primary resets Secondary #1 password -> sessions revoked immediately, mustChangePassword: true
    const resetSa1 = await srv.api(
      `/api/admin/users/${sa1.id}/reset-password`,
      { method: 'POST', body: JSON.stringify({ newPassword: 'ResetSaPassword9!' }) },
      { cookie: ownerLogin.cookie, csrf: ownerLogin.csrf },
    );
    assert.equal(resetSa1.status, 200);
    const afterResetSess = await srv.api('/api/auth/session', { method: 'GET' }, { cookie: sa1Login.cookie });
    assert.equal(afterResetSess.status, 200);
    assert.equal(afterResetSess.data.authenticated, false);
    assert.equal(
      (await srv.api('/api/auth/me', { method: 'GET' }, { cookie: sa1Login.cookie })).status,
      401,
    );

    const sa1Relogin = await srv.api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: sa1.email, password: 'ResetSaPassword9!' }),
    });
    assert.equal(sa1Relogin.status, 200);
    assert.equal(sa1Relogin.data.user.mustChangePassword, true);

    // Primary cannot hard-delete Secondary Super Admin
    const delSa1 = await srv.api(
      `/api/admin/users/${sa1.id}`,
      { method: 'DELETE' },
      { cookie: ownerLogin.cookie, csrf: ownerLogin.csrf },
    );
    assert.equal(delSa1.status, 403);

    // Primary deactivates Secondary #1 -> sessions revoked immediately & login blocked
    const deactSa1 = await srv.api(
      `/api/admin/super-admins/${sa1.id}/deactivate`,
      { method: 'PATCH', body: JSON.stringify({ reason: 'Role rotation' }) },
      { cookie: ownerLogin.cookie, csrf: ownerLogin.csrf },
    );
    assert.equal(deactSa1.status, 200);
    assert.equal(deactSa1.data.user.status, 'Inactive');
    const afterDeactSess = await srv.api('/api/auth/session', { method: 'GET' }, { cookie: sa1Relogin.cookie });
    assert.equal(afterDeactSess.status, 200);
    assert.equal(afterDeactSess.data.authenticated, false);
    assert.equal(
      (await srv.api('/api/auth/me', { method: 'GET' }, { cookie: sa1Relogin.cookie })).status,
      401,
    );
    assert.equal(
      (await srv.api('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: sa1.email, password: 'ResetSaPassword9!' }) })).status,
      403,
    );

    // Primary reactivates Secondary #1 -> login works again
    const reactSa1 = await srv.api(
      `/api/admin/super-admins/${sa1.id}/reactivate`,
      { method: 'PATCH', body: JSON.stringify({ reason: 'Returned to duty' }) },
      { cookie: ownerLogin.cookie, csrf: ownerLogin.csrf },
    );
    assert.equal(reactSa1.status, 200);
    assert.equal(reactSa1.data.user.status, 'Active');
    assert.equal(
      (await srv.api('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: sa1.email, password: 'ResetSaPassword9!' }) })).status,
      200,
    );

    // CLI recovery still targets ONLY Primary Super Admin when Secondary Super Admins exist
    const recovered = await recoverSuperAdminPassword({
      repo,
      expectedEmail: primary.email,
      newPassword: 'RecoveredOwner99!',
      confirmPassword: 'RecoveredOwner99!',
      reason: 'Verify multi-SA recovery',
      operatorLabel: 'TEST_CLI',
    });
    assert.equal(recovered.email, primary.email.toLowerCase());

    // First-run setup targets isMainAdmin === true specifically
    const unclaimed = buildProductionDataset();
    unclaimed.users.push({
      ...sa1,
      id: 'usr-pre-sec',
      email: 'pre-sec@lidheartcenter.com',
      isMainAdmin: false,
      permissions: getDefaultPermissionsForRole('SUPER_ADMIN'),
    });
    setRepositoryForTesting(new MemoryPreviewRepository(unclaimed));
    const setupRes = await srv.api('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({
        email: 'real-owner@lidheartcenter.com',
        name: 'Real Clinic Owner',
        password: 'RealOwnerPassword1!',
        confirmPassword: 'RealOwnerPassword1!',
      }),
    });
    assert.equal(setupRes.status, 200);
    assert.equal(setupRes.data.user.isMainAdmin, true);
    assert.equal(setupRes.data.user.email, 'real-owner@lidheartcenter.com');
  } finally {
    await srv.close();
    setRepositoryForTesting(null);
  }
});

test('Migration 0006 static integrity: drops uq_single_super_admin, retains uq_single_main_admin, adds permission_version, returns OLD on DELETE, uses advisory lock, checks tgtype 28, never drops/disables trigger', () => {
  const sql = fs.readFileSync(
    path.resolve(process.cwd(), 'src/db/migrations/0006_multi_super_admin.sql'),
    'utf8',
  );
  const noComments = sql.replace(/--[^\n]*/g, '');
  assert.match(noComments, /permission_version\s+INTEGER\s+NOT\s+NULL\s+DEFAULT\s+1/i);
  assert.match(noComments, /chk_users_permission_version_positive/i);
  assert.match(noComments, /DROP\s+INDEX\s+IF\s+EXISTS\s+uq_single_super_admin/i);
  assert.match(noComments, /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+protect_main_admin_account\(\)/i);
  assert.match(noComments, /IF\s+TG_OP\s*=\s*'DELETE'\s+THEN\s+RETURN\s+OLD;\s+END\s+IF;/i);
  assert.match(noComments, /pg_advisory_xact_lock\(hashtext\('lid_super_admin_setup'\)\)/i);
  assert.match(noComments, /\(trig_type\s*&\s*28\)\s*<>\s*28/i);
  assert.equal(/DROP\s+TRIGGER/i.test(noComments), false);
  assert.equal(/DISABLE\s+TRIGGER/i.test(noComments), false);
  assert.match(noComments, /PRIMARY SUPER ADMIN/i);
  assert.match(noComments, /last active Super Admin/i);
});

test('Post-audit remediation: role change without explicit permissions preserves Primary-granted owner-catalog keys and classifies audit actions accurately', async () => {
  const { repo, primary, admin } = makeSeededRepo();
  setRepositoryForTesting(repo);
  const srv = await startTestServer();
  try {
    const ownerLogin = await srv.api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: primary.email, password: 'OwnerPass123!' }),
    });
    assert.equal(ownerLogin.status, 200);

    // Primary creates Secondary Super Admin
    const saRes = await srv.api(
      '/api/admin/super-admins',
      {
        method: 'POST',
        body: JSON.stringify({
          name: 'Secondary Audit SA',
          email: 'secondary-audit@lidheartcenter.com',
          phone: '01733000011',
          password: 'StrongPassword1!',
          confirmPassword: 'StrongPassword1!',
        }),
      },
      { cookie: ownerLogin.cookie, csrf: ownerLogin.csrf },
    );
    assert.equal(saRes.status, 201);
    const sa = saRes.data.user;

    const saLogin = await srv.api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: sa.email, password: 'StrongPassword1!' }),
    });
    assert.equal(saLogin.status, 200);

    // Primary grants owner-catalog permission 'cabins.manage' to Admin
    const grantRes = await srv.api(
      `/api/admin/users/${admin.id}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ permissions: [...admin.permissions, 'cabins.manage'] }),
      },
      { cookie: ownerLogin.cookie, csrf: ownerLogin.csrf },
    );
    assert.equal(grantRes.status, 200);
    assert.ok(grantRes.data.user.permissions.includes('cabins.manage'));

    // Secondary changes Admin's role to MANAGER WITHOUT explicit permissions payload
    // -> 'cabins.manage' MUST be preserved (never silently removed)
    const roleChangeBySa = await srv.api(
      `/api/admin/users/${admin.id}`,
      { method: 'PATCH', body: JSON.stringify({ role: 'MANAGER' }) },
      { cookie: saLogin.cookie, csrf: saLogin.csrf },
    );
    assert.equal(roleChangeBySa.status, 200);
    assert.equal(roleChangeBySa.data.user.role, 'MANAGER');
    assert.ok(roleChangeBySa.data.user.permissions.includes('cabins.manage'));

    // Primary changes MANAGER back to ADMIN WITHOUT explicit permissions payload
    // -> 'cabins.manage' MUST still be preserved until explicitly revoked
    const roleChangeByPrimary = await srv.api(
      `/api/admin/users/${admin.id}`,
      { method: 'PATCH', body: JSON.stringify({ role: 'ADMIN' }) },
      { cookie: ownerLogin.cookie, csrf: ownerLogin.csrf },
    );
    assert.equal(roleChangeByPrimary.status, 200);
    assert.equal(roleChangeByPrimary.data.user.role, 'ADMIN');
    assert.ok(roleChangeByPrimary.data.user.permissions.includes('cabins.manage'));

    // Audit action accuracy: Admin attempting to modify self logs ACCESS_DENIED (not MAIN_ADMIN_PROTECTION_BLOCKED)
    const adminLogin = await srv.api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: admin.email, password: 'AdminPass123!' }),
    });
    assert.equal(adminLogin.status, 200);
    const selfBlock = await srv.api(
      `/api/admin/users/${admin.id}`,
      { method: 'PATCH', body: JSON.stringify({ permissions: ['patients.view'] }) },
      { cookie: adminLogin.cookie, csrf: adminLogin.csrf },
    );
    assert.equal(selfBlock.status, 403);

    const primaryAttack = await srv.api(
      `/api/admin/users/${primary.id}`,
      { method: 'PATCH', body: JSON.stringify({ status: 'Inactive' }) },
      { cookie: adminLogin.cookie, csrf: adminLogin.csrf },
    );
    assert.equal(primaryAttack.status, 403);

    const audits = await repo.withTransaction((tx) => tx.listAuditLogs());
    assert.ok(
      audits.some((a) => a.action === 'ACCESS_DENIED' && a.recordId === admin.id),
      'Expected ACCESS_DENIED audit action for non-owner self-modification block',
    );
    assert.ok(
      audits.some((a) => a.action === 'MAIN_ADMIN_PROTECTION_BLOCKED' && a.recordId === primary.id),
      'Expected MAIN_ADMIN_PROTECTION_BLOCKED audit action for Primary owner attack',
    );
  } finally {
    await srv.close();
    setRepositoryForTesting(null);
  }
});

test('Post-audit remediation: backup restoration preserves Primary & Secondary Super Admins, deactivates absent Secondary, prevents ownership hijack, and revokes sessions', async () => {
  const { repo, primary, employee } = makeSeededRepo();

  // Take backup BEFORE Secondary Super Admin exists
  const { computeSha256 } = await import('./crypto.ts');
  const preBackupSnap = await repo.exportBackupSnapshot();
  const preChecksum = computeSha256(preBackupSnap);
  await repo.withTransaction((tx) =>
    tx.insertBackup(
      {
        id: 'bkp-pre-sa',
        backupCode: 'BKP-001',
        createdAt: new Date().toISOString(),
        createdById: primary.id,
        createdByName: primary.name,
        environmentMode: 'production',
        scope: 'Full Clinic Database',
        checksumSha256: preChecksum,
        status: 'Verified',
        notes: 'Pre-Secondary SA backup',
        recordCounts: { patients: preBackupSnap.patients.length },
      },
      preBackupSnap,
    ),
  );

  // Add a Secondary Super Admin AFTER backup and open an active session
  const secondary = {
    ...primary,
    id: 'usr-sec-after',
    userCode: 'USR-777',
    name: 'Post Backup SA',
    email: 'post-backup-sa@lidheartcenter.com',
    isMainAdmin: false,
    status: 'Active' as const,
    permissionVersion: 3,
  };
  await repo.withTransaction(async (tx) => {
    await tx.insertUser(secondary);
  });
  await repo.createSession({
    id: 'ses-sec-after',
    userId: secondary.id,
    tokenHash: 'tok-sec-after',
    ipAddress: '127.0.0.1',
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    revokedAt: null,
    createdAt: new Date().toISOString(),
  });

  // 1. Restore pre-Secondary backup: Primary remains Active, Secondary preserved as Inactive (NOT deleted), session revoked
  await repo.restoreBackupSnapshot(preBackupSnap, 'bkp-pre-sa');
  const usersAfter1 = await repo.withTransaction((tx) => tx.listUsers());
  const preservedPrimary = usersAfter1.find((u) => u.id === primary.id);
  const preservedSec = usersAfter1.find((u) => u.id === secondary.id);
  assert.ok(preservedPrimary && preservedPrimary.isMainAdmin && preservedPrimary.status === 'Active');
  assert.ok(preservedSec && preservedSec.role === 'SUPER_ADMIN' && preservedSec.status === 'Inactive');
  assert.equal(await repo.findActiveSessionByTokenHash('tok-sec-after'), null);

  // 2. Restore backup where Secondary is present with older/tampered role & missing Primary -> Primary preserved, Secondary stays SUPER_ADMIN
  const olderSnap = await repo.exportBackupSnapshot();
  olderSnap.users = olderSnap.users
    .filter((u) => u.id !== primary.id)
    .map((u) =>
      u.id === secondary.id
        ? { ...u, role: 'ADMIN' as const, status: 'Active' as const, permissionVersion: 1 }
        : u.id === employee.id
          ? { ...u, isMainAdmin: true }
          : u,
    );
  const hijackChecksum = computeSha256(olderSnap);
  await repo.withTransaction((tx) =>
    tx.insertBackup(
      {
        id: 'bkp-hijack-test',
        backupCode: 'BKP-002',
        createdAt: new Date().toISOString(),
        createdById: primary.id,
        createdByName: primary.name,
        environmentMode: 'production',
        scope: 'Full Clinic Database',
        checksumSha256: hijackChecksum,
        status: 'Verified',
        notes: 'Ownership hijack & downgrade test backup',
        recordCounts: { patients: olderSnap.patients.length },
      },
      olderSnap,
    ),
  );

  await repo.restoreBackupSnapshot(olderSnap, 'bkp-hijack-test');
  const usersAfter2 = await repo.withTransaction((tx) => tx.listUsers());
  assert.equal(usersAfter2.filter((u) => u.isMainAdmin).length, 1);
  assert.equal(usersAfter2.find((u) => u.id === primary.id)?.isMainAdmin, true);
  assert.equal(usersAfter2.find((u) => u.id === employee.id)?.isMainAdmin, false);
  const secAfter2 = usersAfter2.find((u) => u.id === secondary.id)!;
  assert.equal(secAfter2.role, 'SUPER_ADMIN');
  assert.equal(secAfter2.status, 'Inactive');
  assert.ok((secAfter2.permissionVersion ?? 1) >= 4);
});

test('Post-audit remediation: PostgresRepository restoreBackupSnapshot SQL protects SUPER_ADMIN rows and serializes locks (mock pool)', async () => {
  const { PostgresRepository } = await import('./store/postgresStore.ts');
  const { computeSha256 } = await import('./crypto.ts');
  const demo = buildDemoDataset();
  const primary = demo.users.find((u) => u.isMainAdmin)!;
  const checksum = computeSha256(demo);
  const queries: string[] = [];
  const fakeClient = {
    query: async (sql: string) => {
      const trimmed = sql.trim();
      queries.push(trimmed);
      if (trimmed.includes('SELECT COUNT(*)::int AS cnt FROM clinic_settings')) {
        return { rows: [{ cnt: 1 }] };
      }
      if (trimmed.includes('SELECT id, checksum_sha256, snapshot_data FROM backups')) {
        return { rows: [{ id: 'bkp-pg-1', checksum_sha256: checksum, snapshot_data: demo }] };
      }
      if (trimmed.includes('SELECT id FROM users WHERE is_main_admin = TRUE')) {
        return { rows: [{ id: primary.id }] };
      }
      return { rows: [] };
    },
    release: () => {},
  };
  const pgRepo = new PostgresRepository({
    connect: async () => fakeClient,
    query: fakeClient.query,
    end: async () => {},
  } as unknown as import('pg').Pool);

  await pgRepo.restoreBackupSnapshot(demo, 'bkp-pg-1');
  assert.ok(queries.some((q) => q.includes("pg_advisory_xact_lock(hashtext('lid_erp_restore'))")));
  assert.ok(queries.some((q) => q.includes("pg_advisory_xact_lock(hashtext('lid_super_admin_setup'))")));
  assert.ok(
    queries.some((q) =>
      /DELETE FROM users WHERE is_main_admin = FALSE AND role <> 'SUPER_ADMIN'/i.test(q),
    ),
  );
  assert.ok(queries.some((q) => /UPDATE users[\s\S]*SET status = 'Inactive'/i.test(q)));
  assert.ok(
    queries.some((q) =>
      /CASE WHEN users\.is_main_admin OR users\.role = 'SUPER_ADMIN' THEN users\.role/i.test(q),
    ),
  );
});

test('Post-audit remediation: concurrent Secondary Super Admin deactivation serializes cleanly and keeps Primary active', async () => {
  const { repo, primary } = makeSeededRepo();
  setRepositoryForTesting(repo);
  const srv = await startTestServer();
  try {
    const ownerLogin = await srv.api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: primary.email, password: 'OwnerPass123!' }),
    });
    assert.equal(ownerLogin.status, 200);

    const [sa1Res, sa2Res] = await Promise.all([
      srv.api(
        '/api/admin/super-admins',
        {
          method: 'POST',
          body: JSON.stringify({
            name: 'Concurrent SA 1',
            email: 'csa1@lidheartcenter.com',
            phone: '01744000001',
            password: 'StrongPassword1!',
            confirmPassword: 'StrongPassword1!',
          }),
        },
        { cookie: ownerLogin.cookie, csrf: ownerLogin.csrf },
      ),
      srv.api(
        '/api/admin/super-admins',
        {
          method: 'POST',
          body: JSON.stringify({
            name: 'Concurrent SA 2',
            email: 'csa2@lidheartcenter.com',
            phone: '01744000002',
            password: 'StrongPassword2!',
            confirmPassword: 'StrongPassword2!',
          }),
        },
        { cookie: ownerLogin.cookie, csrf: ownerLogin.csrf },
      ),
    ]);
    assert.equal(sa1Res.status, 201);
    assert.equal(sa2Res.status, 201);

    const [d1, d2] = await Promise.all([
      srv.api(
        `/api/admin/super-admins/${sa1Res.data.user.id}/deactivate`,
        { method: 'PATCH', body: JSON.stringify({ reason: 'Concurrent deactivation 1' }) },
        { cookie: ownerLogin.cookie, csrf: ownerLogin.csrf },
      ),
      srv.api(
        `/api/admin/super-admins/${sa2Res.data.user.id}/deactivate`,
        { method: 'PATCH', body: JSON.stringify({ reason: 'Concurrent deactivation 2' }) },
        { cookie: ownerLogin.cookie, csrf: ownerLogin.csrf },
      ),
    ]);
    assert.equal(d1.status, 200);
    assert.equal(d2.status, 200);

    const users = await repo.withTransaction((tx) => tx.listUsers());
    const activeSuperAdmins = users.filter((u) => u.role === 'SUPER_ADMIN' && u.status === 'Active');
    assert.equal(activeSuperAdmins.length, 1);
    assert.equal(activeSuperAdmins[0].id, primary.id);
    assert.equal(activeSuperAdmins[0].isMainAdmin, true);
  } finally {
    await srv.close();
    setRepositoryForTesting(null);
  }
});
