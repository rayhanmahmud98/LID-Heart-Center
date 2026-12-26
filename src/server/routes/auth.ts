import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import {
  computeCsrfToken,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  verifyPassword,
} from '../crypto.ts';
import {
  CSRF_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  buildAuditLog,
  clearSessionCookies,
  getClientIp,
  parseCookies,
  requireAuth,
  resolveRequestSession,
  sanitizeUser,
  setCsrfCookie,
  setSessionCookies,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import {
  SERVICE_UNAVAILABLE_MESSAGE,
  getRepository,
  isDatabaseUnavailableError,
} from '../store/index.ts';
import { normalizeEmail, validateNewPasswordPolicy } from '../../shared/profileRules.ts';
import { getDefaultPermissionsForRole } from '../../shared/rbac.ts';
import { loginSchema } from '../../shared/validation.ts';
import type { StoredUserRecord } from '../seed/demoData.ts';

const router = Router();

const setupSuperAdminSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.').max(160),
  name: z
    .string()
    .trim()
    .refine((v) => v === '' || (v.length >= 2 && v.length <= 120), {
      message: 'Full name must be between 2 and 120 characters.',
    })
    .optional(),
  phone: z.string().trim().max(24).optional(),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
  confirmPassword: z.string().min(1, 'Please confirm your password.').max(128),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().optional(),
  newPassword: z.string().min(8, 'New password must be at least 8 characters').max(128),
  confirmPassword: z.string().optional(),
});

router.get('/bootstrap-status', async (_req, res) => {
  try {
    const repo = getRepository();
    const storageStatus = await repo.getStorageStatus();
    if (storageStatus.mode === 'postgresql' && !storageStatus.postgresConnected) {
      res.status(503).json({
        clinicName: 'LID Heart Center',
        address: 'Nawab Sirajuddaula Road, Chattogram, Bangladesh',
        runtimeEnvironment: storageStatus.runtimeEnvironment,
        environmentMode: 'production',
        needsInitialClaim: false,
        storageStatus,
        serviceUnavailable: true,
        error: SERVICE_UNAVAILABLE_MESSAGE,
      });
      return;
    }
    const result = await repo.withTransaction(async (tx) => {
      const settings = await tx.getSettings();
      const mainAdminClaimed = await tx.isMainAdminClaimed();
      return {
        clinicName: settings.clinicName,
        address: settings.address,
        runtimeEnvironment: storageStatus.runtimeEnvironment,
        environmentMode: storageStatus.environmentMode,
        needsInitialClaim: !mainAdminClaimed && !process.env['MAIN_ADMIN_INITIAL_PASSWORD'],
        storageStatus,
      };
    });
    res.json(result);
  } catch (err) {
    if (isDatabaseUnavailableError(err)) {
      res.status(503).json({
        clinicName: 'LID Heart Center',
        address: 'Nawab Sirajuddaula Road, Chattogram, Bangladesh',
        runtimeEnvironment: 'production',
        environmentMode: 'production',
        needsInitialClaim: false,
        storageStatus: {
          mode: 'postgresql',
          postgresConfigured: false,
          postgresConnected: false,
          runtimeEnvironment: 'production',
          environmentMode: 'production',
          notice: SERVICE_UNAVAILABLE_MESSAGE,
        },
        serviceUnavailable: true,
        error: SERVICE_UNAVAILABLE_MESSAGE,
      });
      return;
    }
    console.error('Bootstrap status error:', err);
    res.status(503).json({ error: SERVICE_UNAVAILABLE_MESSAGE });
  }
});

// Direct First-Run Super Admin registration (atomic, locked, single-owner, scrypt-hashed, no email/SMTP dependency)
router.post('/setup', async (req, res) => {
  const parsed = setupSuperAdminSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid setup input.' });
    return;
  }

  if (parsed.data.password !== parsed.data.confirmPassword) {
    res.status(400).json({ error: 'Password and confirm password do not match.' });
    return;
  }

  const policyError = validateNewPasswordPolicy(parsed.data.password);
  if (policyError) {
    res.status(400).json({ error: policyError });
    return;
  }

  const email = normalizeEmail(parsed.data.email);
  const fullName = parsed.data.name?.trim() || '';
  const phone = parsed.data.phone?.trim() || '';
  const ip = getClientIp(req);
  const repo = getRepository();

  try {
    const txResult = await repo.withTransaction(async (tx) => {
      // Serialize concurrent first-run setup requests inside PostgreSQL
      await tx.acquireSuperAdminSetupLock();

      const claimed = await tx.isMainAdminClaimed();
      const users = await tx.listUsers();
      const existingOwner = users.find((u) => u.isMainAdmin);

      if (
        claimed ||
        Boolean(process.env['MAIN_ADMIN_INITIAL_PASSWORD']) ||
        Boolean(existingOwner?.passwordHash)
      ) {
        await tx.insertAuditLog(
          buildAuditLog({
            user: null,
            action: 'SUPER_ADMIN_SETUP_BLOCKED',
            module: 'Auth',
            recordType: 'User',
            recordId: email,
            description: `Blocked duplicate first-run Super Admin registration attempt for ${email}.`,
            success: false,
            reason: 'Super Admin account is already registered and locked',
            ipAddress: ip,
          }),
        );
        return {
          ok: false as const,
          status: 409,
          error: 'Super Admin setup has already been completed and is permanently locked.',
        };
      }

      const existingByEmail = await tx.findUserByEmail(email);
      if (existingByEmail && existingByEmail.id !== existingOwner?.id) {
        return {
          ok: false as const,
          status: 409,
          error: 'This email address is already registered to another account.',
        };
      }

      const settings = await tx.getSettings();
      const nowIso = new Date().toISOString();
      const passwordHash = hashPassword(parsed.data.password);

      let activatedUser: StoredUserRecord;
      if (existingOwner) {
        if (
          !existingOwner.isMainAdmin ||
          existingOwner.role !== 'SUPER_ADMIN' ||
          existingOwner.status !== 'Active'
        ) {
          await tx.insertAuditLog(
            buildAuditLog({
              user: null,
              action: 'SUPER_ADMIN_SETUP_BLOCKED',
              module: 'Auth',
              recordType: 'User',
              recordId: existingOwner.id,
              description: `Blocked first-run Super Admin registration because existing owner record integrity check failed.`,
              success: false,
              reason: 'Existing Main Admin account is not active SUPER_ADMIN',
              ipAddress: ip,
            }),
          );
          return {
            ok: false as const,
            status: 409,
            error: 'Existing Super Admin account cannot be claimed in its current state.',
          };
        }

        const claimedUser = await tx.claimInitialMainAdmin({
          id: existingOwner.id,
          email,
          name: fullName || null,
          phone: phone || null,
          passwordHash,
          lastLogin: nowIso,
        });
        if (!claimedUser) {
          await tx.insertAuditLog(
            buildAuditLog({
              user: null,
              action: 'SUPER_ADMIN_SETUP_BLOCKED',
              module: 'Auth',
              recordType: 'User',
              recordId: existingOwner.id,
              description: `Blocked duplicate first-run Super Admin claim attempt for ${email}.`,
              success: false,
              reason: 'Main Admin account was already claimed',
              ipAddress: ip,
            }),
          );
          return {
            ok: false as const,
            status: 409,
            error: 'Super Admin setup has already been completed and is permanently locked.',
          };
        }
        activatedUser = claimedUser;
      } else {
        activatedUser = {
          id: 'usr-main-1',
          userCode: 'USR-001',
          name: fullName || 'Clinic Owner',
          email,
          phone: phone || '01700000000',
          role: 'SUPER_ADMIN',
          legacyRole: 'MAIN_ADMIN',
          permissions: getDefaultPermissionsForRole('SUPER_ADMIN', 'MAIN_ADMIN'),
          isMainAdmin: true,
          status: 'Active',
          passwordHash,
          mustChangePassword: false,
          emailVerifiedAt: null,
          createdAt: nowIso,
          lastLogin: nowIso,
        };
        await tx.insertUser(activatedUser);
      }

      await tx.setMainAdminClaimed(true);

      await tx.insertAuditLog(
        buildAuditLog({
          user: activatedUser,
          action: 'SUPER_ADMIN_REGISTERED',
          module: 'Auth',
          recordType: 'User',
          recordId: activatedUser.id,
          description: `Initial Super Admin account registered (${email}) and first-run setup permanently locked.`,
          success: true,
          ipAddress: ip,
        }),
      );

      return {
        ok: true as const,
        user: activatedUser,
        timeoutMinutes: settings.sessionTimeoutMinutes || 480,
      };
    });

    if (!txResult.ok) {
      res.status(txResult.status).json({ error: txResult.error });
      return;
    }

    const rawToken = generateSessionToken();
    const tokenHash = hashSessionToken(rawToken);
    await repo.createSession({
      id: `ses-${crypto.randomUUID()}`,
      userId: txResult.user.id,
      tokenHash,
      ipAddress: ip,
      expiresAt: new Date(Date.now() + txResult.timeoutMinutes * 60 * 1000).toISOString(),
      revokedAt: null,
      createdAt: new Date().toISOString(),
    });

    setSessionCookies(req, res, rawToken, tokenHash, txResult.timeoutMinutes * 60);
    res.json({ user: sanitizeUser(txResult.user), csrfToken: computeCsrfToken(tokenHash) });
  } catch (err) {
    if (isDatabaseUnavailableError(err)) {
      res.status(503).json({ error: SERVICE_UNAVAILABLE_MESSAGE });
      return;
    }
    console.error('Super Admin setup error:', err);
    res.status(500).json({ error: 'Unable to complete Super Admin registration.' });
  }
});

// Reject legacy claim-main-admin endpoint so all setup goes through validated /api/auth/setup
router.post('/claim-main-admin', (_req, res) => {
  res.status(403).json({
    error: 'Use /api/auth/setup for first-run Super Admin registration.',
  });
});

router.post('/login', async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid credentials' });
    return;
  }

  const repo = getRepository();
  const ip = getClientIp(req);

  try {
    const result = await repo.withTransaction(async (tx) => {
      const user = await tx.findUserByEmail(parsed.data.email);
      if (!user || !user.passwordHash || !verifyPassword(parsed.data.password, user.passwordHash)) {
        await tx.insertAuditLog(
          buildAuditLog({
            user: user ? { id: user.id, name: user.name, role: user.role } : null,
            action: 'LOGIN_FAILED',
            module: 'Auth',
            recordType: 'UserSession',
            recordId: parsed.data.email,
            description: `Failed sign-in attempt for ${parsed.data.email}.`,
            success: false,
            reason: 'Invalid email or password',
            ipAddress: ip,
          }),
        );
        return { ok: false as const, status: 401, error: 'Invalid email or password.' };
      }

      if (user.status !== 'Active') {
        await tx.insertAuditLog(
          buildAuditLog({
            user,
            action: 'LOGIN_BLOCKED',
            module: 'Auth',
            recordType: 'UserSession',
            recordId: user.id,
            description: `Blocked sign-in for ${user.status} account ${user.email}.`,
            success: false,
            reason: `Account status is ${user.status}`,
            ipAddress: ip,
          }),
        );
        return {
          ok: false as const,
          status: 403,
          error: `Account is ${user.status}. Contact your administrator.`,
        };
      }

      const settings = await tx.getSettings();
      const updated = { ...user, lastLogin: new Date().toISOString() };
      await tx.updateUser(updated);
      await tx.insertAuditLog(
        buildAuditLog({
          user: updated,
          action: 'LOGIN_SUCCESS',
          module: 'Auth',
          recordType: 'UserSession',
          recordId: updated.id,
          description: `${updated.name} (${updated.role}) signed in.`,
          success: true,
          ipAddress: ip,
        }),
      );
      return {
        ok: true as const,
        user: updated,
        timeoutMinutes: settings.sessionTimeoutMinutes || 480,
      };
    });

    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    const rawToken = generateSessionToken();
    const tokenHash = hashSessionToken(rawToken);
    await repo.createSession({
      id: `ses-${crypto.randomUUID()}`,
      userId: result.user.id,
      tokenHash,
      ipAddress: ip,
      expiresAt: new Date(Date.now() + result.timeoutMinutes * 60 * 1000).toISOString(),
      revokedAt: null,
      createdAt: new Date().toISOString(),
    });

    setSessionCookies(req, res, rawToken, tokenHash, result.timeoutMinutes * 60);
    res.json({ user: sanitizeUser(result.user), csrfToken: computeCsrfToken(tokenHash) });
  } catch (err) {
    if (isDatabaseUnavailableError(err)) {
      res.status(503).json({ error: SERVICE_UNAVAILABLE_MESSAGE });
      return;
    }
    console.error('Login error:', err);
    res.status(500).json({ error: 'Authentication failed.' });
  }
});

router.get('/session', async (req, res) => {
  try {
    const repo = getRepository();
    const storageStatus = await repo.getStorageStatus();
    if (storageStatus.mode === 'postgresql' && !storageStatus.postgresConnected) {
      res.json({ authenticated: false, user: null, storageStatus, csrfToken: null });
      return;
    }
    const cookies = parseCookies(req.headers.cookie);
    const resolved = await resolveRequestSession(req);
    if (!resolved) {
      if (cookies[SESSION_COOKIE_NAME] || cookies[CSRF_COOKIE_NAME]) {
        clearSessionCookies(req, res);
      }
      res.json({ authenticated: false, user: null, storageStatus, csrfToken: null });
      return;
    }
    const csrfToken = computeCsrfToken(resolved.tokenHash);
    if (cookies[CSRF_COOKIE_NAME] !== csrfToken) {
      setCsrfCookie(req, res, resolved.tokenHash);
    }
    res.setHeader('X-Permission-Version', String(resolved.user.permissionVersion ?? 1));
    res.json({ authenticated: true, user: resolved.user, storageStatus, csrfToken });
  } catch (err) {
    if (isDatabaseUnavailableError(err)) {
      res.status(503).json({ error: SERVICE_UNAVAILABLE_MESSAGE });
      return;
    }
    console.error('Session status error:', err);
    res.status(500).json({ error: 'Unable to verify session.' });
  }
});

router.get('/me', requireAuth, async (req: AuthenticatedRequest, res) => {
  const repo = getRepository();
  const storageStatus = await repo.getStorageStatus();
  const csrfToken = req.authTokenHash ? computeCsrfToken(req.authTokenHash) : '';
  const cookies = parseCookies(req.headers.cookie);
  if (req.authTokenHash && cookies[CSRF_COOKIE_NAME] !== csrfToken) {
    setCsrfCookie(req, res, req.authTokenHash);
  }
  res.json({ user: req.authUser, storageStatus, csrfToken });
});

router.post('/logout', requireAuth, async (req: AuthenticatedRequest, res) => {
  const repo = getRepository();
  if (req.authTokenHash) {
    await repo.revokeSession(req.authTokenHash);
  }
  if (req.authUser) {
    await repo.appendAuditLog(
      buildAuditLog({
        user: req.authUser,
        action: 'LOGOUT',
        module: 'Auth',
        recordType: 'UserSession',
        recordId: req.authUser.id,
        description: `${req.authUser.name} signed out.`,
        success: true,
        ipAddress: getClientIp(req),
      }),
    );
  }
  clearSessionCookies(req, res);
  res.json({ ok: true });
});

router.post('/change-password', requireAuth, async (req: AuthenticatedRequest, res) => {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid password input' });
    return;
  }

  if (
    parsed.data.confirmPassword !== undefined &&
    parsed.data.confirmPassword !== parsed.data.newPassword
  ) {
    res.status(400).json({ error: 'New password and confirmation password do not match.' });
    return;
  }

  const policyError = validateNewPasswordPolicy(parsed.data.newPassword);
  if (policyError) {
    res.status(400).json({ error: policyError });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;
  const ip = getClientIp(req);
  let failedAuditReason: string | null = null;

  try {
    await repo.withTransaction(async (tx) => {
      const target = await tx.findUserById(actor.id);
      if (!target) throw new Error('Account not found.');
      if (target.passwordHash) {
        if (
          !parsed.data.currentPassword ||
          !verifyPassword(parsed.data.currentPassword, target.passwordHash)
        ) {
          failedAuditReason = 'Current password verification failed';
          throw new Error('Current password is incorrect.');
        }
        if (verifyPassword(parsed.data.newPassword, target.passwordHash)) {
          throw new Error('New password must be different from your current password.');
        }
      }
      await tx.updateUser({
        ...target,
        passwordHash: hashPassword(parsed.data.newPassword),
        mustChangePassword: false,
      });
      await tx.revokeUserSessions(actor.id);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'PASSWORD_CHANGED',
          module: 'USER_PROFILE',
          recordType: 'User',
          recordId: actor.id,
          description: `${actor.name} updated their account password and revoked all active sessions.`,
          success: true,
          ipAddress: ip,
        }),
      );
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'SESSION_REVOKED',
          module: 'Auth',
          recordType: 'UserSession',
          recordId: actor.id,
          description: `All active sessions revoked for ${actor.name} after password change.`,
          success: true,
          ipAddress: ip,
        }),
      );
    });
    clearSessionCookies(req, res);
    res.json({ ok: true, requiresReauth: true });
  } catch (err) {
    if (failedAuditReason) {
      await repo.appendAuditLog(
        buildAuditLog({
          user: actor,
          action: 'PASSWORD_CHANGED',
          module: 'USER_PROFILE',
          recordType: 'User',
          recordId: actor.id,
          description: `Failed password change attempt for ${actor.name}.`,
          success: false,
          reason: failedAuditReason,
          ipAddress: ip,
        }),
      );
    }
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to change password.' });
  }
});

export default router;
