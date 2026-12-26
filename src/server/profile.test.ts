import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApiApp } from './app.ts';
import { hashPassword } from './crypto.ts';
import { buildDemoDataset } from './seed/demoData.ts';
import { MemoryPreviewRepository } from './store/memoryStore.ts';
import { PostgresRepository } from './store/postgresStore.ts';
import { setRepositoryForTesting } from './store/index.ts';
import {
  detectImageMimeFromMagicBytes,
  isValidStorageKey,
  LocalDiskProfilePhotoStorage,
  setProfilePhotoStorageForTesting,
  validateUploadedPhotoBuffer,
} from './storage/profilePhotoStorage.ts';

import {
  detectPrivilegedFieldAttempt,
  evaluatePasswordStrength,
  getInitials,
  MAX_PROFILE_PHOTO_BYTES,
  normalizeEmail,
  normalizeOptionalPhone,
  validateNewPasswordPolicy,
} from '../shared/profileRules.ts';

const FIXTURE_PASSWORD = 'ProfileTestPassword#2026';
const FIXTURE_PASSWORD_HASH = hashPassword(FIXTURE_PASSWORD);

// Minimal valid image byte headers for magic-byte + serving tests
const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
);
const TINY_JPEG_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
  0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
]);
const TINY_WEBP_BYTES = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x14, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c,
  0x08, 0x00, 0x00, 0x00, 0x2f, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
]);

interface SessionClient {
  cookieHeader: string;
  csrfToken: string;
  user: Record<string, unknown>;
}

async function startTestServer(options: { disableRateLimit?: boolean } = {}) {
  const ds = buildDemoDataset();
  ds.users = ds.users.map((u) => ({ ...u, passwordHash: FIXTURE_PASSWORD_HASH }));
  const repo = new MemoryPreviewRepository(ds);
  setRepositoryForTesting(repo);

  const tempPhotoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lid-profile-photo-test-'));
  const photoStorage = new LocalDiskProfilePhotoStorage(tempPhotoDir);
  setProfilePhotoStorageForTesting(photoStorage);

  const app = createApiApp({ disableRateLimit: options.disableRateLimit ?? true });
  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const cleanup = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    setProfilePhotoStorageForTesting(null);
    setRepositoryForTesting(null);
    fs.rmSync(tempPhotoDir, { recursive: true, force: true });
  };

  return { repo, photoStorage, tempPhotoDir, baseUrl, cleanup };
}

function extractCookies(res: Response): string {
  const anyHeaders = res.headers as unknown as { getSetCookie?: () => string[] };
  const raw = anyHeaders.getSetCookie ? anyHeaders.getSetCookie() : [];
  if (raw.length > 0) {
    return raw.map((c) => c.split(';')[0]).join('; ');
  }
  const single = res.headers.get('set-cookie');
  return single ? single.split(';')[0] : '';
}

async function demoSignIn(baseUrl: string, userId: string): Promise<SessionClient> {
  const ds = buildDemoDataset();
  const target = ds.users.find((u) => u.id === userId);
  assert.ok(target, `Fixture user ${userId} not found`);
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: JSON.stringify({ email: target.email, password: FIXTURE_PASSWORD }),
  });
  assert.equal(res.status, 200, `Login failed for ${userId}`);
  const data = (await res.json()) as { user: Record<string, unknown>; csrfToken: string };
  return {
    cookieHeader: extractCookies(res),
    csrfToken: data.csrfToken,
    user: data.user,
  };
}

async function passwordSignIn(
  baseUrl: string,
  email: string,
  password: string,
): Promise<{ status: number; client: SessionClient | null; body: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: JSON.stringify({ email, password }),
  });
  const body = (await res.json()) as Record<string, unknown>;
  if (res.status !== 200) {
    return { status: res.status, client: null, body };
  }
  return {
    status: 200,
    client: {
      cookieHeader: extractCookies(res),
      csrfToken: String(body.csrfToken ?? ''),
      user: body.user as Record<string, unknown>,
    },
    body,
  };
}

function buildMultipartBody(
  fieldName: string,
  filename: string,
  mimeType: string,
  bytes: Buffer,
): { body: Buffer; contentType: string } {
  const boundary = '----LidTestBoundary987654321';
  const head = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
      `Content-Type: ${mimeType}\r\n\r\n`,
    'utf8',
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return {
    body: Buffer.concat([head, bytes, tail]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

// ============================================================================
// 1. Pure Rules & Photo Storage Security Unit Tests
// ============================================================================
test('Profile rules normalize email/phone, evaluate passwords, and detect privileged fields', () => {
  assert.equal(normalizeEmail('  Doctor.Khan@LIDHeart.org  '), 'doctor.khan@lidheart.org');
  assert.equal(normalizeOptionalPhone(''), '');
  assert.equal(normalizeOptionalPhone('+880 1711-223344'), '01711223344');

  assert.equal(getInitials('Sadia Afrin'), 'SA');
  assert.equal(getInitials('Clinic'), 'CL');

  const weak = evaluatePasswordStrength('abc');
  assert.equal(weak.label, 'Weak');
  assert.notEqual(validateNewPasswordPolicy('abc'), null);

  const strong = evaluatePasswordStrength('ClinicPass#2026');
  assert.equal(strong.label, 'Strong');
  assert.equal(validateNewPasswordPolicy('ClinicPass#2026'), null);
  assert.notEqual(validateNewPasswordPolicy('lowercaseonly'), null);

  const attempted = detectPrivilegedFieldAttempt({
    name: 'Ok',
    role: 'SUPER_ADMIN',
    salaryPaisa: 9999999,
    permissions: ['users.manage'],
  });
  assert.deepEqual(attempted.sort(), ['permissions', 'role', 'salaryPaisa']);
});

test('Photo magic-byte validation and path traversal confinement block unsafe files', async () => {
  assert.equal(detectImageMimeFromMagicBytes(TINY_PNG_BYTES), 'image/png');
  assert.equal(detectImageMimeFromMagicBytes(TINY_JPEG_BYTES), 'image/jpeg');
  assert.equal(detectImageMimeFromMagicBytes(TINY_WEBP_BYTES), 'image/webp');
  assert.equal(detectImageMimeFromMagicBytes(Buffer.from('<svg onload="alert(1)"/>')), null);
  assert.equal(detectImageMimeFromMagicBytes(Buffer.from('<html>not image</html>')), null);

  // Spoofed MIME header (PNG bytes declared as image/jpeg) must fail
  const mismatch = validateUploadedPhotoBuffer(TINY_PNG_BYTES, 'image/jpeg');
  assert.equal(mismatch.ok, false);
  if (!mismatch.ok) assert.equal(mismatch.status, 400);

  // Oversize buffer must fail with 413
  const huge = Buffer.alloc(MAX_PROFILE_PHOTO_BYTES + 16, 0xaa);
  TINY_PNG_BYTES.copy(huge, 0);
  const oversize = validateUploadedPhotoBuffer(huge, 'image/png');
  assert.equal(oversize.ok, false);
  if (!oversize.ok) assert.equal(oversize.status, 413);

  // Path traversal & unsafe storage keys must be rejected
  assert.equal(isValidStorageKey('../etc/passwd'), false);
  assert.equal(isValidStorageKey('usr_123.svg'), false);
  assert.equal(isValidStorageKey('sub/usr_123.jpg'), false);
  assert.equal(isValidStorageKey('usr-rec-1_0123456789abcdef.png'), true);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lid-storage-unit-'));
  try {
    const storage = new LocalDiskProfilePhotoStorage(tmp);
    const saved = await storage.save('usr-rec-1', TINY_PNG_BYTES, 'image/png');
    assert.equal(isValidStorageKey(saved.storageKey), true);
    const readBack = await storage.read(saved.storageKey);
    assert.deepEqual(readBack, TINY_PNG_BYTES);
    assert.equal(await storage.read('../package.json'), null);
    await storage.remove(saved.storageKey);
    assert.equal(await storage.read(saved.storageKey), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// 2. All Four Canonical Roles Access & Own-Profile Update Tests
// ============================================================================
test('All four roles (SUPER_ADMIN, ADMIN, MANAGER, EMPLOYEE) can view and update own profile safely', async () => {
  const { baseUrl, cleanup } = await startTestServer();
  try {
    // Unauthenticated access must fail with 401
    const unauth = await fetch(`${baseUrl}/api/auth/profile`);
    assert.equal(unauth.status, 401);

    const roleAccounts = [
      { id: 'usr-main-1', expectedRole: 'SUPER_ADMIN', address: '100 Clinic Owner Ave' },
      { id: 'usr-sys-1', expectedRole: 'ADMIN', address: '200 Admin Wing Road' },
      { id: 'usr-mgr-1', expectedRole: 'MANAGER', address: '300 Manager Floor St' },
      { id: 'usr-rec-1', expectedRole: 'EMPLOYEE', address: '400 Reception Desk Lane' },
    ];

    for (const acc of roleAccounts) {
      const client = await demoSignIn(baseUrl, acc.id);
      const getRes = await fetch(`${baseUrl}/api/auth/profile`, {
        headers: { Cookie: client.cookieHeader },
      });
      assert.equal(getRes.status, 200, `${acc.expectedRole} GET /api/auth/profile failed`);
      const profile = (await getRes.json()) as {
        user: Record<string, unknown>;
        accountInfo: Record<string, unknown>;
      };
      assert.equal(profile.accountInfo.role, acc.expectedRole);
      assert.equal(profile.accountInfo.userId, acc.id);
      // Never leak passwordHash, profilePhotoPath, or payroll salaryPaisa
      assert.equal('passwordHash' in profile.user, false);
      assert.equal('profilePhotoPath' in profile.user, false);
      assert.equal('salaryPaisa' in profile.accountInfo, false);

      const patchRes = await fetch(`${baseUrl}/api/auth/profile`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: client.cookieHeader,
          'X-Requested-With': 'XMLHttpRequest',
          'X-CSRF-Token': client.csrfToken,
        },
        body: JSON.stringify({
          address: acc.address,
          areaLocation: 'Chattogram',
          emergencyContactName: 'Family Contact',
          emergencyContactPhone: '+8801812345678',
          gender: 'Prefer not to say',
        }),
      });
      assert.equal(patchRes.status, 200, `${acc.expectedRole} PATCH /api/auth/profile failed`);
      const updated = (await patchRes.json()) as { user: Record<string, unknown> };
      assert.equal(updated.user.address, acc.address);
      assert.equal(updated.user.emergencyContactPhone, '01812345678');

      const actRes = await fetch(`${baseUrl}/api/auth/profile/activity`, {
        headers: { Cookie: client.cookieHeader },
      });
      assert.equal(actRes.status, 200);
      const actJson = (await actRes.json()) as { activity: Array<{ action: string }> };
      assert.ok(
        actJson.activity.some((item) => item.action === 'PROFILE_UPDATED'),
        `${acc.expectedRole} should see PROFILE_UPDATED in own activity`,
      );
    }
  } finally {
    await cleanup();
  }
});

// ============================================================================
// 3. Mass Assignment & Ownership Isolation Tests
// ============================================================================
test('Self-service profile blocks privileged field tampering with 403 and logs ACCESS_DENIED', async () => {
  const { repo, baseUrl, cleanup } = await startTestServer();
  try {
    const employee = await demoSignIn(baseUrl, 'usr-rec-1');
    const beforeUser = await repo.withTransaction((tx) => tx.findUserById('usr-rec-1'));
    const beforeAdmin = await repo.withTransaction((tx) => tx.findUserById('usr-main-1'));

    const maliciousPayloads = [
      { role: 'SUPER_ADMIN' },
      { permissions: ['users.manage', 'backup.manage'] },
      { status: 'INACTIVE' },
      { isMainAdmin: true },
      { salaryPaisa: 90000000 },
      { userId: 'usr-main-1', name: 'Hijacked' },
      { department: 'Executive Board' },
      { joiningDate: '2020-01-01' },
    ];

    for (const payload of maliciousPayloads) {
      const res = await fetch(`${baseUrl}/api/auth/profile`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: employee.cookieHeader,
          'X-Requested-With': 'XMLHttpRequest',
          'X-CSRF-Token': employee.csrfToken,
        },
        body: JSON.stringify(payload),
      });
      assert.equal(res.status, 403, `Expected 403 for payload ${JSON.stringify(payload)}`);
    }

    const afterUser = await repo.withTransaction((tx) => tx.findUserById('usr-rec-1'));
    const afterAdmin = await repo.withTransaction((tx) => tx.findUserById('usr-main-1'));
    assert.equal(afterUser?.role, beforeUser?.role);
    assert.equal(afterUser?.isMainAdmin, false);
    assert.equal(afterAdmin?.name, beforeAdmin?.name);

    const logs = await repo.withTransaction((tx) => tx.listAuditLogs(50));
    const denied = logs.filter((l) => l.module === 'USER_PROFILE' && l.action === 'ACCESS_DENIED');
    assert.ok(denied.length >= maliciousPayloads.length);
  } finally {
    await cleanup();
  }
});

// ============================================================================
// 4. Instant Email & Phone Change (NO Email Verification / OTP) Tests
// ============================================================================
test('Email and phone update immediately without verification, keep session valid, and allow immediate login', async () => {
  const { repo, baseUrl, cleanup } = await startTestServer();
  try {
    // Give seeded employee an active password so we can verify immediate login with the new email
    let empEmail = '';
    await repo.withTransaction(async (tx) => {
      const emp = await tx.findUserById('usr-rec-1');
      assert.ok(emp);
      empEmail = emp.email;
      await tx.updateUser({ ...emp, passwordHash: hashPassword('Reception#2026') });
    });

    const loginRes = await passwordSignIn(baseUrl, empEmail, 'Reception#2026');
    assert.equal(loginRes.status, 200);
    assert.ok(loginRes.client);
    const employee = loginRes.client;
    const oldEmail = String(employee.user.email);
    const newEmail = 'sadia.updated@lidheartcenter.com';

    // Duplicate email rejected with 409 (owner@lidheartcenter.com belongs to usr-main-1)
    const dupEmailRes = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: employee.cookieHeader,
        'X-Requested-With': 'XMLHttpRequest',
        'X-CSRF-Token': employee.csrfToken,
      },
      body: JSON.stringify({ email: 'owner@lidheartcenter.com' }),
    });
    assert.equal(dupEmailRes.status, 409);

    // Invalid email rejected with 400
    const badEmailRes = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: employee.cookieHeader,
        'X-Requested-With': 'XMLHttpRequest',
        'X-CSRF-Token': employee.csrfToken,
      },
      body: JSON.stringify({ email: 'not-an-email' }),
    });
    assert.equal(badEmailRes.status, 400);

    // Invalid phone rejected with 400
    const badPhoneRes = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: employee.cookieHeader,
        'X-Requested-With': 'XMLHttpRequest',
        'X-CSRF-Token': employee.csrfToken,
      },
      body: JSON.stringify({ phone: '12345' }),
    });
    assert.equal(badPhoneRes.status, 400);

    // Duplicate phone rejected with 409
    const owner = await repo.withTransaction((tx) => tx.findUserById('usr-main-1'));
    const dupPhoneRes = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: employee.cookieHeader,
        'X-Requested-With': 'XMLHttpRequest',
        'X-CSRF-Token': employee.csrfToken,
      },
      body: JSON.stringify({ phone: owner!.phone }),
    });
    assert.equal(dupPhoneRes.status, 409);

    // Valid instant email + phone update (no verification required)
    const staffBefore = (await repo.withTransaction((tx) => tx.listStaff())).find(
      (s) => s.userId === 'usr-rec-1',
    );
    const updateRes = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: employee.cookieHeader,
        'X-Requested-With': 'XMLHttpRequest',
        'X-CSRF-Token': employee.csrfToken,
      },
      body: JSON.stringify({
        name: 'Sadia Afrin Rahman',
        email: '  SADIA.UPDATED@LIDHEARTCENTER.COM ',
        phone: '+880 1799-887766',
      }),
    });
    assert.equal(updateRes.status, 200);
    const updateJson = (await updateRes.json()) as {
      user: Record<string, unknown>;
      updatedFields: string[];
    };
    assert.equal(updateJson.user.email, newEmail);
    assert.equal(updateJson.user.phone, '01799887766');
    assert.ok(updateJson.updatedFields.includes('email'));
    assert.ok(updateJson.updatedFields.includes('phone'));

    // Current session stays valid with updated user
    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: employee.cookieHeader },
    });
    assert.equal(meRes.status, 200);
    const meJson = (await meRes.json()) as { user: Record<string, unknown> };
    assert.equal(meJson.user.email, newEmail);

    // Linked staff profile contact details synced, while salary & HR metadata stay untouched
    const staffAfter = (await repo.withTransaction((tx) => tx.listStaff())).find(
      (s) => s.userId === 'usr-rec-1',
    );
    assert.equal(staffAfter?.email, newEmail);
    assert.equal(staffAfter?.phone, '01799887766');
    assert.equal(staffAfter?.salaryPaisa, staffBefore?.salaryPaisa);
    assert.equal(staffAfter?.department, staffBefore?.department);

    // Immediate login with new email works (demo password for seeded employee is Reception#2026)
    const oldLogin = await passwordSignIn(baseUrl, oldEmail, 'Reception#2026');
    assert.equal(oldLogin.status, 401);
    const newLogin = await passwordSignIn(baseUrl, newEmail, 'Reception#2026');
    assert.equal(newLogin.status, 200);
    assert.equal(newLogin.client?.user.email, newEmail);

    // Audit logs recorded PROFILE_EMAIL_CHANGED and PROFILE_PHONE_CHANGED
    const logs = await repo.withTransaction((tx) => tx.listAuditLogs(30));
    assert.ok(logs.some((l) => l.action === 'PROFILE_EMAIL_CHANGED' && l.module === 'USER_PROFILE'));
    assert.ok(logs.some((l) => l.action === 'PROFILE_PHONE_CHANGED' && l.module === 'USER_PROFILE'));
  } finally {
    await cleanup();
  }
});

// ============================================================================
// 5. Profile Photo Upload, Replacement, Removal & Access Control Tests
// ============================================================================
test('Profile photo supports PNG/JPEG/WebP upload, replacement, removal, and blocks invalid/oversize/cross-account access', async () => {
  const { repo, tempPhotoDir, baseUrl, cleanup } = await startTestServer();
  try {
    const employee = await demoSignIn(baseUrl, 'usr-rec-1');
    const manager = await demoSignIn(baseUrl, 'usr-mgr-1');

    // 1. Valid PNG upload
    const pngMultipart = buildMultipartBody('photo', 'avatar.png', 'image/png', TINY_PNG_BYTES);
    const up1 = await fetch(`${baseUrl}/api/auth/profile/photo`, {
      method: 'POST',
      headers: {
        'Content-Type': pngMultipart.contentType,
        Cookie: employee.cookieHeader,
        'X-Requested-With': 'XMLHttpRequest',
        'X-CSRF-Token': employee.csrfToken,
      },
      body: new Uint8Array(pngMultipart.body),
    });
    assert.equal(up1.status, 200);
    const up1Json = (await up1.json()) as { photoUrl: string; user: Record<string, unknown> };
    assert.match(up1Json.photoUrl, /^\/api\/auth\/profile\/photo\?v=/);

    const filesAfterFirst = fs.readdirSync(tempPhotoDir);
    assert.equal(filesAfterFirst.length, 1);

    // Serve own photo returns exact PNG bytes & hardening headers
    const getOwn = await fetch(`${baseUrl}${up1Json.photoUrl}`, {
      headers: { Cookie: employee.cookieHeader },
    });
    assert.equal(getOwn.status, 200);
    assert.equal(getOwn.headers.get('content-type'), 'image/png');
    assert.equal(getOwn.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await getOwn.arrayBuffer()), TINY_PNG_BYTES);

    // Cross-account photo access must be blocked with 403 and audited
    const crossAccess = await fetch(`${baseUrl}/api/auth/profile/photo/usr-rec-1`, {
      headers: { Cookie: manager.cookieHeader },
    });
    assert.equal(crossAccess.status, 403);

    // 2. Replace with JPEG and verify old PNG file is removed from disk
    const jpgMultipart = buildMultipartBody('photo', 'new-face.jpg', 'image/jpeg', TINY_JPEG_BYTES);
    const up2 = await fetch(`${baseUrl}/api/auth/profile/photo`, {
      method: 'POST',
      headers: {
        'Content-Type': jpgMultipart.contentType,
        Cookie: employee.cookieHeader,
        'X-Requested-With': 'XMLHttpRequest',
        'X-CSRF-Token': employee.csrfToken,
      },
      body: new Uint8Array(jpgMultipart.body),
    });
    assert.equal(up2.status, 200);
    const filesAfterReplace = fs.readdirSync(tempPhotoDir);
    assert.equal(filesAfterReplace.length, 1);
    assert.notEqual(filesAfterReplace[0], filesAfterFirst[0]);

    // 3. Replace with WebP
    const webpMultipart = buildMultipartBody('photo', 'face.webp', 'image/webp', TINY_WEBP_BYTES);
    const up3 = await fetch(`${baseUrl}/api/auth/profile/photo`, {
      method: 'POST',
      headers: {
        'Content-Type': webpMultipart.contentType,
        Cookie: employee.cookieHeader,
        'X-Requested-With': 'XMLHttpRequest',
        'X-CSRF-Token': employee.csrfToken,
      },
      body: new Uint8Array(webpMultipart.body),
    });
    assert.equal(up3.status, 200);

    // 4. Reject spoofed SVG disguised as image/jpeg
    const fakeImg = buildMultipartBody(
      'photo',
      'evil.jpg',
      'image/jpeg',
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
    );
    const badRes = await fetch(`${baseUrl}/api/auth/profile/photo`, {
      method: 'POST',
      headers: {
        'Content-Type': fakeImg.contentType,
        Cookie: employee.cookieHeader,
        'X-Requested-With': 'XMLHttpRequest',
        'X-CSRF-Token': employee.csrfToken,
      },
      body: new Uint8Array(fakeImg.body),
    });
    assert.equal(badRes.status, 400);

    // 5. Reject oversize (> 5 MB) upload with 413
    const hugeBuf = Buffer.alloc(MAX_PROFILE_PHOTO_BYTES + 2048, 0x11);
    TINY_PNG_BYTES.copy(hugeBuf, 0);
    const hugeMultipart = buildMultipartBody('photo', 'huge.png', 'image/png', hugeBuf);
    const hugeRes = await fetch(`${baseUrl}/api/auth/profile/photo`, {
      method: 'POST',
      headers: {
        'Content-Type': hugeMultipart.contentType,
        Cookie: employee.cookieHeader,
        'X-Requested-With': 'XMLHttpRequest',
        'X-CSRF-Token': employee.csrfToken,
      },
      body: new Uint8Array(hugeMultipart.body),
    });
    assert.equal(hugeRes.status, 413);

    // 6. Remove photo -> restores default avatar and deletes disk file
    const delRes = await fetch(`${baseUrl}/api/auth/profile/photo`, {
      method: 'DELETE',
      headers: {
        Cookie: employee.cookieHeader,
        'X-Requested-With': 'XMLHttpRequest',
        'X-CSRF-Token': employee.csrfToken,
      },
    });
    assert.equal(delRes.status, 200);
    const delJson = (await delRes.json()) as { user: Record<string, unknown> };
    assert.equal(delJson.user.profilePhotoUrl, null);
    assert.equal(fs.readdirSync(tempPhotoDir).length, 0);

    const afterDelPhoto = await fetch(`${baseUrl}/api/auth/profile/photo`, {
      headers: { Cookie: employee.cookieHeader },
    });
    assert.equal(afterDelPhoto.status, 404);

    const logs = await repo.withTransaction((tx) => tx.listAuditLogs(40));
    assert.ok(logs.some((l) => l.action === 'PROFILE_PHOTO_UPDATED' && l.module === 'USER_PROFILE'));
    assert.ok(logs.some((l) => l.action === 'PROFILE_PHOTO_REMOVED' && l.module === 'USER_PROFILE'));
    assert.ok(logs.some((l) => l.action === 'ACCESS_DENIED' && l.recordType === 'ProfilePhoto'));
  } finally {
    await cleanup();
  }
});

// ============================================================================
// 6. Password Change Validation, Session Revocation & Audit Safety Tests
// ============================================================================
test('Password change enforces current password, policy, confirm match, revokes all sessions, and never logs secrets', async () => {
  const { repo, baseUrl, cleanup } = await startTestServer();
  try {
    await repo.withTransaction(async (tx) => {
      const emp = await tx.findUserById('usr-rec-1');
      assert.ok(emp);
      await tx.updateUser({ ...emp, passwordHash: hashPassword('Reception#2026') });
    });

    // Open two concurrent sessions for the same employee
    const sessionA = await passwordSignIn(baseUrl, 'reception@lidheartcenter.com', 'Reception#2026');
    const sessionB = await passwordSignIn(baseUrl, 'reception@lidheartcenter.com', 'Reception#2026');
    assert.equal(sessionA.status, 200);
    assert.equal(sessionB.status, 200);
    const clientA = sessionA.client!;
    const clientB = sessionB.client!;

    const postPw = (body: Record<string, unknown>) =>
      fetch(`${baseUrl}/api/auth/change-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: clientA.cookieHeader,
          'X-Requested-With': 'XMLHttpRequest',
          'X-CSRF-Token': clientA.csrfToken,
        },
        body: JSON.stringify(body),
      });

    // Wrong current password
    const wrongCur = await postPw({
      currentPassword: 'WrongPassword#9',
      newPassword: 'BrandNewPass#2026',
      confirmPassword: 'BrandNewPass#2026',
    });
    assert.equal(wrongCur.status, 400);

    // Mismatched confirmPassword
    const mismatch = await postPw({
      currentPassword: 'Reception#2026',
      newPassword: 'BrandNewPass#2026',
      confirmPassword: 'DifferentPass#2026',
    });
    assert.equal(mismatch.status, 400);

    // Weak password policy
    const weak = await postPw({
      currentPassword: 'Reception#2026',
      newPassword: 'password123',
      confirmPassword: 'password123',
    });
    assert.equal(weak.status, 400);

    // Reuse of current password
    const reuse = await postPw({
      currentPassword: 'Reception#2026',
      newPassword: 'Reception#2026',
      confirmPassword: 'Reception#2026',
    });
    assert.equal(reuse.status, 400);

    // Valid password change
    const newSecret = 'ClinicSecure#9988';
    const okRes = await postPw({
      currentPassword: 'Reception#2026',
      newPassword: newSecret,
      confirmPassword: newSecret,
    });
    assert.equal(okRes.status, 200);

    // Both concurrent sessions must now be revoked (401)
    const checkA = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: clientA.cookieHeader },
    });
    const checkB = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: clientB.cookieHeader },
    });
    assert.equal(checkA.status, 401);
    assert.equal(checkB.status, 401);

    // Old password rejected, new password succeeds
    const oldAttempt = await passwordSignIn(baseUrl, 'reception@lidheartcenter.com', 'Reception#2026');
    assert.equal(oldAttempt.status, 401);
    const newAttempt = await passwordSignIn(baseUrl, 'reception@lidheartcenter.com', newSecret);
    assert.equal(newAttempt.status, 200);

    // Audit logs must include PASSWORD_CHANGED and NEVER contain any password plaintext or hash
    const logs = await repo.withTransaction((tx) => tx.listAuditLogs(40));
    const pwLogs = logs.filter((l) => l.action === 'PASSWORD_CHANGED' && l.module === 'USER_PROFILE');
    assert.ok(pwLogs.some((l) => l.success === false));
    assert.ok(pwLogs.some((l) => l.success === true));
    const serializedLogs = JSON.stringify(pwLogs);
    assert.equal(serializedLogs.includes(newSecret), false);
    assert.equal(serializedLogs.includes('Reception#2026'), false);
    assert.equal(serializedLogs.includes('scrypt'), false);
  } finally {
    await cleanup();
  }
});

// ============================================================================
// 7. CSRF, Rate Limiting & PostgreSQL Migration / Repository Alignment Tests
// ============================================================================
test('Profile mutations enforce CSRF and password change enforces rate limiting', async () => {
  const { baseUrl, cleanup } = await startTestServer({ disableRateLimit: false });
  try {
    const client = await demoSignIn(baseUrl, 'usr-rec-1');

    // Missing CSRF token must be blocked with 403 on PATCH /profile and DELETE /profile/photo
    const noCsrfPatch = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: client.cookieHeader,
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({ address: 'No CSRF' }),
    });
    assert.equal(noCsrfPatch.status, 403);

    const noCsrfPhotoDel = await fetch(`${baseUrl}/api/auth/profile/photo`, {
      method: 'DELETE',
      headers: {
        Cookie: client.cookieHeader,
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
    assert.equal(noCsrfPhotoDel.status, 403);

    // Password change rate limiter triggers 429 on 11th request
    let got429 = false;
    for (let i = 0; i < 12; i += 1) {
      const res = await fetch(`${baseUrl}/api/auth/change-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: client.cookieHeader,
          'X-Requested-With': 'XMLHttpRequest',
          'X-CSRF-Token': client.csrfToken,
        },
        body: JSON.stringify({
          currentPassword: 'WrongPassword#1',
          newPassword: 'AnotherPass#2026',
          confirmPassword: 'AnotherPass#2026',
        }),
      });
      if (res.status === 429) {
        got429 = true;
        break;
      }
    }
    assert.equal(got429, true, 'Expected 429 Too Many Requests after 10 password change attempts');
  } finally {
    await cleanup();
  }
});

test('Migration 0003 and PostgresRepository stay aligned on all 9 self-service profile columns', async () => {
  const migrationPath = path.resolve(process.cwd(), 'src/db/migrations/0003_user_profile_fields.sql');
  const sql = fs.readFileSync(migrationPath, 'utf8');
  const requiredCols = [
    'date_of_birth',
    'gender',
    'address',
    'area_location',
    'emergency_contact_name',
    'emergency_contact_phone',
    'profile_photo_path',
    'profile_photo_mime',
    'profile_photo_updated_at',
  ];
  for (const col of requiredCols) {
    assert.ok(sql.includes(`ADD COLUMN IF NOT EXISTS ${col}`), `Missing column ${col} in 0003 migration`);
  }

  // Mock PG pool verifies ensureInitialized runs 0003 and updateUser binds all 19 parameters cleanly
  const executedSql: Array<{ text: string; params?: unknown[] }> = [];
  const fakeClient = {
    query: async (text: string, params?: unknown[]) => {
      executedSql.push({ text, params });
      if (/SELECT COUNT\(\*\)::int AS cnt FROM clinic_settings/i.test(text)) {
        return { rows: [{ cnt: 1 }] };
      }
      return { rows: [] };
    },
    release: () => {},
  };
  const fakePool = {
    connect: async () => fakeClient,
    query: fakeClient.query,
    end: async () => {},
  };

  const pgRepo = new PostgresRepository(fakePool as unknown as import('pg').Pool);

  await pgRepo.withTransaction(async (tx) => {
    await tx.updateUser({
      id: 'usr-rec-1',
      userCode: 'USR-0004',
      name: 'Sadia Afrin',
      email: 'sadia@lidheartcenter.com',
      phone: '01711111111',
      role: 'EMPLOYEE',
      legacyRole: 'RECEPTIONIST',
      permissions: ['patients.view'],
      isMainAdmin: false,
      status: 'Active',
      passwordHash: 'hash',
      createdAt: '2026-01-01T00:00:00.000Z',
      lastLogin: null,
      dateOfBirth: '1996-05-12',
      gender: 'Female',
      address: 'Agrabad, Chattogram',
      areaLocation: 'Agrabad',
      emergencyContactName: 'Karim Afrin',
      emergencyContactPhone: '01811111111',
      profilePhotoPath: 'usr-rec-1_abc123.png',
      profilePhotoMime: 'image/png',
      profilePhotoUpdatedAt: '2026-05-01T10:00:00.000Z',
    });
  });

  assert.ok(
    executedSql.some((q) => q.text.includes('profile_photo_updated_at')),
    'PostgresRepository initialization should apply 0003_user_profile_fields.sql',
  );

  const updateCall = executedSql.find((q) => /UPDATE users SET/i.test(q.text));
  assert.ok(updateCall, 'Expected UPDATE users query');
  assert.equal(updateCall.params?.length, 22);
  assert.equal(updateCall.params?.[0], 'usr-rec-1');
  assert.equal(updateCall.params?.[9], '1996-05-12');
  assert.equal(updateCall.params?.[10], 'Female');
  assert.equal(updateCall.params?.[15], 'usr-rec-1_abc123.png');
  assert.equal(updateCall.params?.[17], '2026-05-01T10:00:00.000Z');
  assert.equal(updateCall.params?.[18], false);
  assert.equal(updateCall.params?.[19], null);
  assert.equal(updateCall.params?.[20], 1);
  assert.equal(updateCall.params?.[21], null);
});
