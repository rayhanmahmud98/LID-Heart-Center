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
import { getRepository } from '../store/index.ts';
import { validateNewPasswordPolicy } from '../../shared/profileRules.ts';
import { isSuperAdmin, ROLE_LABELS, toCanonicalRole } from '../../shared/rbac.ts';
import { loginSchema } from '../../shared/validation.ts';

const router = Router();

const claimAdminSchema = z.object({
  password: z.string().min(8, 'Owner password must be at least 8 characters'),
});

const demoLoginSchema = z.object({
  userId: z.string().min(1),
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
    const result = await repo.withTransaction(async (tx) => {
      const settings = await tx.getSettings();
      const mainAdminClaimed = await tx.isMainAdminClaimed();
      const users = await tx.listUsers();
      const demoAccounts =
        settings.environmentMode === 'demo'
          ? users
              .filter((u) => u.status === 'Active')
              .map((u) => {
                const canonical = toCanonicalRole(u.role);
                return {
                  id: u.id,
                  name: u.name,
                  email: u.email,
                  role: canonical,
                  legacyRole: u.legacyRole ?? null,
                  roleLabel: ROLE_LABELS[canonical],
                };
              })
          : [];
      return {
        clinicName: settings.clinicName,
        address: settings.address,
        environmentMode: settings.environmentMode,
        needsInitialClaim: !mainAdminClaimed && !process.env['MAIN_ADMIN_INITIAL_PASSWORD'],
        storageStatus,
        demoAccounts,
      };
    });
    res.json(result);
  } catch (err) {
    console.error('Bootstrap status error:', err);
    res.status(500).json({ error: 'Unable to load clinic system status.' });
  }
});

router.post('/claim-main-admin', async (req, res) => {
  const parsed = claimAdminSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid password' });
    return;
  }

  try {
    const repo = getRepository();
    const ip = getClientIp(req);
    const { user, rawToken, timeoutMinutes } = await repo.withTransaction(async (tx) => {
      const claimed = await tx.isMainAdminClaimed();
      if (claimed || process.env['MAIN_ADMIN_INITIAL_PASSWORD']) {
        throw new Error('Main Admin password is already configured.');
      }
      const settings = await tx.getSettings();
      const users = await tx.listUsers();
      const mainAdmin = users.find((u) => isSuperAdmin(u));
      if (!mainAdmin) {
        throw new Error('Main Admin account record not found.');
      }
      const nextHash = hashPassword(parsed.data.password);
      const updatedMain = {
        ...mainAdmin,
        passwordHash: nextHash,
        lastLogin: new Date().toISOString(),
      };
      await tx.updateUser(updatedMain);
      await tx.setMainAdminClaimed(true);

      await tx.insertAuditLog(
        buildAuditLog({
          user: updatedMain,
          action: 'MAIN_ADMIN_CLAIM',
          module: 'Auth',
          recordType: 'User',
          recordId: updatedMain.id,
          description: 'Initial Main Admin ownership password configured.',
          success: true,
          ipAddress: ip,
        }),
      );

      const token = generateSessionToken();
      return { user: updatedMain, rawToken: token, timeoutMinutes: settings.sessionTimeoutMinutes || 480 };
    });

    const tokenHash = hashSessionToken(rawToken);
    await repo.createSession({
      id: `ses-${crypto.randomUUID()}`,
      userId: user.id,
      tokenHash,
      ipAddress: ip,
      expiresAt: new Date(Date.now() + timeoutMinutes * 60 * 1000).toISOString(),
      revokedAt: null,
      createdAt: new Date().toISOString(),
    });

    setSessionCookies(req, res, rawToken, tokenHash, timeoutMinutes * 60);
    res.json({ user: sanitizeUser(user), csrfToken: computeCsrfToken(tokenHash) });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to claim Main Admin account.';
    res.status(400).json({ error: message });
  }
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
      return { ok: true as const, user: updated, timeoutMinutes: settings.sessionTimeoutMinutes || 480 };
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
    console.error('Login error:', err);
    res.status(500).json({ error: 'Authentication failed.' });
  }
});

router.post('/demo-login', async (req, res) => {
  const parsed = demoLoginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Select a valid demo account.' });
    return;
  }

  const repo = getRepository();
  const ip = getClientIp(req);

  try {
    const result = await repo.withTransaction(async (tx) => {
      const settings = await tx.getSettings();
      if (settings.environmentMode !== 'demo') {
        return {
          ok: false as const,
          status: 403,
          error: 'Demo quick sign-in is disabled in production mode.',
        };
      }
      const user = await tx.findUserById(parsed.data.userId);
      if (!user || user.status !== 'Active') {
        return { ok: false as const, status: 404, error: 'Active demo user not found.' };
      }

      const updated = { ...user, lastLogin: new Date().toISOString() };
      await tx.updateUser(updated);
      await tx.insertAuditLog(
        buildAuditLog({
          user: updated,
          action: 'DEMO_LOGIN',
          module: 'Auth',
          recordType: 'UserSession',
          recordId: updated.id,
          description: `Demo session started as ${updated.name} (${updated.role}).`,
          success: true,
          ipAddress: ip,
        }),
      );
      return { ok: true as const, user: updated, timeoutMinutes: settings.sessionTimeoutMinutes || 480 };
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
    console.error('Demo login error:', err);
    res.status(500).json({ error: 'Unable to start demo session.' });
  }
});

router.get('/session', async (req, res) => {
  try {
    const repo = getRepository();
    const storageStatus = await repo.getStorageStatus();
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
    res.json({ authenticated: true, user: resolved.user, storageStatus, csrfToken });
  } catch (err) {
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
      });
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
    });
    await repo.revokeUserSessions(actor.id);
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
