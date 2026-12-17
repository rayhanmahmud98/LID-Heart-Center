import { Router } from 'express';
import {
  buildAuditLog,
  getClientIp,
  requireAuth,
  sanitizeUser,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { getRepository } from '../store/index.ts';
import type { IClinicTx } from '../store/types.ts';
import type { StoredUserRecord } from '../seed/demoData.ts';
import {
  extractUploadedPhotoFromRequest,
  getProfilePhotoStorage,
} from '../storage/profilePhotoStorage.ts';
import {
  detectPrivilegedFieldAttempt,
  normalizeEmail,
  normalizeOptionalPhone,
  selfServiceProfileUpdateSchema,
} from '../../shared/profileRules.ts';
import { ROLE_LABELS, toCanonicalRole } from '../../shared/rbac.ts';
import type {
  ProfileActivityItem,
  StaffProfile,
  UserProfileAccountInfo,
} from '../../shared/types.ts';
import { normalizeBdPhone } from '../../shared/validation.ts';

const router = Router();

const PROFILE_ACTIVITY_ACTIONS = new Set([
  'PROFILE_UPDATED',
  'PROFILE_EMAIL_CHANGED',
  'PROFILE_PHONE_CHANGED',
  'PROFILE_PHOTO_UPDATED',
  'PROFILE_PHOTO_REMOVED',
  'PASSWORD_CHANGED',
  'PASSWORD_CHANGE',
  'LOGIN_SUCCESS',
  'DEMO_LOGIN',
  'LOGOUT',
  'MAIN_ADMIN_CLAIM',
]);

function buildAccountInfo(
  user: StoredUserRecord,
  linkedStaff: StaffProfile | null,
): UserProfileAccountInfo {
  const canonicalRole = toCanonicalRole(user.role);
  return {
    userId: user.id,
    userCode: user.userCode,
    employeeId: linkedStaff?.staffCode ?? null,
    role: canonicalRole,
    roleLabel: ROLE_LABELS[canonicalRole],
    department: linkedStaff?.department ?? null,
    designation: linkedStaff?.designation ?? null,
    status: user.status,
    joiningDate: linkedStaff?.joiningDate ?? null,
    createdAt: user.createdAt,
    lastLogin: user.lastLogin,
    isMainAdmin: user.isMainAdmin,
  };
}

async function findLinkedStaff(tx: IClinicTx, userId: string): Promise<StaffProfile | null> {
  const staff = await tx.listStaff();
  return staff.find((s) => s.userId === userId) ?? null;
}

class ProfileRouteError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

router.get('/profile', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const actor = req.authUser!;
    const repo = getRepository();
    const payload = await repo.withTransaction(async (tx) => {
      const user = await tx.findUserById(actor.id);
      if (!user) return null;
      const linkedStaff = await findLinkedStaff(tx, user.id);
      return {
        user: sanitizeUser(user),
        accountInfo: buildAccountInfo(user, linkedStaff),
        photoStorage: getProfilePhotoStorage().getStatus(),
      };
    });
    if (!payload) {
      res.status(404).json({ error: 'User profile not found.' });
      return;
    }
    res.json(payload);
  } catch (err) {
    console.error('Get profile error:', err);
    res.status(500).json({ error: 'Unable to load your profile.' });
  }
});

router.patch('/profile', requireAuth, async (req: AuthenticatedRequest, res) => {
  const actor = req.authUser!;
  const repo = getRepository();
  const ip = getClientIp(req);

  const rawBody =
    req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? (req.body as Record<string, unknown>)
      : null;

  if (!rawBody) {
    res.status(400).json({ error: 'Invalid profile update payload.' });
    return;
  }

  // Explicitly block and audit any attempt to tamper with privileged/ownership fields
  const attemptedPrivileged = detectPrivilegedFieldAttempt(rawBody);
  if (attemptedPrivileged.length > 0) {
    await repo.appendAuditLog(
      buildAuditLog({
        user: actor,
        action: 'ACCESS_DENIED',
        module: 'USER_PROFILE',
        recordType: 'User',
        recordId: actor.id,
        description: `Blocked self-service attempt to modify restricted account fields: ${attemptedPrivileged.join(', ')}.`,
        success: false,
        reason: 'Attempted modification of read-only or privileged account fields',
        ipAddress: ip,
      }),
    );
    res.status(403).json({
      error: `Cannot modify restricted account fields (${attemptedPrivileged.join(', ')}). Contact an authorized administrator.`,
    });
    return;
  }

  const parsed = selfServiceProfileUpdateSchema.safeParse(rawBody);
  if (!parsed.success) {
    res.status(400).json({
      error: parsed.error.issues[0]?.message ?? 'Invalid profile update fields.',
    });
    return;
  }

  try {
    const result = await repo.withTransaction(async (tx) => {
      const existing = await tx.findUserById(actor.id);
      if (!existing) {
        throw new ProfileRouteError(404, 'User account not found.');
      }

      const allUsers = await tx.listUsers();

      const nextName = parsed.data.name !== undefined ? parsed.data.name : existing.name;
      const nextEmail =
        parsed.data.email !== undefined ? normalizeEmail(parsed.data.email) : existing.email;
      const nextPhone =
        parsed.data.phone !== undefined ? normalizeBdPhone(parsed.data.phone) : existing.phone;
      const nextDateOfBirth =
        parsed.data.dateOfBirth !== undefined
          ? parsed.data.dateOfBirth
            ? parsed.data.dateOfBirth.trim()
            : null
          : (existing.dateOfBirth ?? null);
      const nextGender =
        parsed.data.gender !== undefined ? parsed.data.gender : (existing.gender ?? '');
      const nextAddress =
        parsed.data.address !== undefined ? parsed.data.address : (existing.address ?? '');
      const nextAreaLocation =
        parsed.data.areaLocation !== undefined
          ? parsed.data.areaLocation
          : (existing.areaLocation ?? '');
      const nextEmergencyContactName =
        parsed.data.emergencyContactName !== undefined
          ? parsed.data.emergencyContactName
          : (existing.emergencyContactName ?? '');
      const nextEmergencyContactPhone =
        parsed.data.emergencyContactPhone !== undefined
          ? normalizeOptionalPhone(parsed.data.emergencyContactPhone)
          : (existing.emergencyContactPhone ?? '');

      const emailChanged = nextEmail !== normalizeEmail(existing.email);
      const phoneChanged = nextPhone !== normalizeBdPhone(existing.phone);

      if (emailChanged) {
        const dupEmail = allUsers.find(
          (u) => u.id !== existing.id && normalizeEmail(u.email) === nextEmail,
        );
        if (dupEmail) {
          throw new ProfileRouteError(409, 'An account with this email address already exists.');
        }
      }

      if (phoneChanged) {
        const dupPhone = allUsers.find(
          (u) => u.id !== existing.id && normalizeBdPhone(u.phone) === nextPhone,
        );
        if (dupPhone) {
          throw new ProfileRouteError(409, 'An account with this phone number already exists.');
        }
      }

      // Explicitly construct updated user preserving all privileged/system fields untouched
      const nextUser: StoredUserRecord = {
        ...existing,
        id: existing.id,
        userCode: existing.userCode,
        role: existing.role,
        legacyRole: existing.legacyRole,
        permissions: existing.permissions,
        isMainAdmin: existing.isMainAdmin,
        status: existing.status,
        passwordHash: existing.passwordHash,
        createdAt: existing.createdAt,
        lastLogin: existing.lastLogin,
        profilePhotoPath: existing.profilePhotoPath ?? null,
        profilePhotoMime: existing.profilePhotoMime ?? null,
        profilePhotoUpdatedAt: existing.profilePhotoUpdatedAt ?? null,
        name: nextName,
        email: nextEmail,
        phone: nextPhone,
        dateOfBirth: nextDateOfBirth,
        gender: nextGender,
        address: nextAddress,
        areaLocation: nextAreaLocation,
        emergencyContactName: nextEmergencyContactName,
        emergencyContactPhone: nextEmergencyContactPhone,
      };

      const changedPersonalFields: string[] = [];
      const prevPersonal: Record<string, unknown> = {};
      const nextPersonal: Record<string, unknown> = {};

      const trackPersonal = (key: string, prevVal: unknown, nextVal: unknown) => {
        if ((prevVal ?? '') !== (nextVal ?? '')) {
          changedPersonalFields.push(key);
          prevPersonal[key] = prevVal ?? '';
          nextPersonal[key] = nextVal ?? '';
        }
      };

      trackPersonal('name', existing.name, nextUser.name);
      trackPersonal('dateOfBirth', existing.dateOfBirth ?? null, nextUser.dateOfBirth ?? null);
      trackPersonal('gender', existing.gender ?? '', nextUser.gender ?? '');
      trackPersonal('address', existing.address ?? '', nextUser.address ?? '');
      trackPersonal('areaLocation', existing.areaLocation ?? '', nextUser.areaLocation ?? '');
      trackPersonal(
        'emergencyContactName',
        existing.emergencyContactName ?? '',
        nextUser.emergencyContactName ?? '',
      );
      trackPersonal(
        'emergencyContactPhone',
        existing.emergencyContactPhone ?? '',
        nextUser.emergencyContactPhone ?? '',
      );

      const updatedFields: string[] = [
        ...changedPersonalFields,
        ...(emailChanged ? ['email'] : []),
        ...(phoneChanged ? ['phone'] : []),
      ];

      await tx.updateUser(nextUser);

      // Keep linked staff directory contact details synced without altering HR/payroll fields
      const linkedStaff = await findLinkedStaff(tx, existing.id);
      if (
        linkedStaff &&
        (linkedStaff.name !== nextUser.name ||
          linkedStaff.email !== nextUser.email ||
          linkedStaff.phone !== nextUser.phone)
      ) {
        await tx.updateStaff({
          ...linkedStaff,
          name: nextUser.name,
          email: nextUser.email,
          phone: nextUser.phone,
        });
      }

      if (emailChanged) {
        await tx.insertAuditLog(
          buildAuditLog({
            user: nextUser,
            action: 'PROFILE_EMAIL_CHANGED',
            module: 'USER_PROFILE',
            recordType: 'User',
            recordId: existing.id,
            description: `${nextUser.name} updated their login email directly from ${existing.email} to ${nextUser.email}.`,
            previousValues: { email: existing.email },
            newValues: { email: nextUser.email },
            success: true,
            ipAddress: ip,
          }),
        );
      }

      if (phoneChanged) {
        await tx.insertAuditLog(
          buildAuditLog({
            user: nextUser,
            action: 'PROFILE_PHONE_CHANGED',
            module: 'USER_PROFILE',
            recordType: 'User',
            recordId: existing.id,
            description: `${nextUser.name} updated their phone number from ${existing.phone} to ${nextUser.phone}.`,
            previousValues: { phone: existing.phone },
            newValues: { phone: nextUser.phone },
            success: true,
            ipAddress: ip,
          }),
        );
      }

      if (changedPersonalFields.length > 0) {
        await tx.insertAuditLog(
          buildAuditLog({
            user: nextUser,
            action: 'PROFILE_UPDATED',
            module: 'USER_PROFILE',
            recordType: 'User',
            recordId: existing.id,
            description: `${nextUser.name} updated personal profile fields (${changedPersonalFields.join(', ')}).`,
            previousValues: prevPersonal,
            newValues: nextPersonal,
            success: true,
            ipAddress: ip,
          }),
        );
      }

      const freshStaff = await findLinkedStaff(tx, existing.id);
      return {
        user: sanitizeUser(nextUser),
        accountInfo: buildAccountInfo(nextUser, freshStaff),
        updatedFields,
      };
    });

    res.json(result);
  } catch (err) {
    if (err instanceof ProfileRouteError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const msg = err instanceof Error ? err.message : 'Unable to update profile.';
    res.status(400).json({ error: msg });
  }
});

router.post('/profile/photo', requireAuth, async (req: AuthenticatedRequest, res) => {
  const actor = req.authUser!;
  const repo = getRepository();
  const storage = getProfilePhotoStorage();
  const ip = getClientIp(req);

  const extracted = await extractUploadedPhotoFromRequest(req);
  if (!extracted.ok) {
    res.status(extracted.status).json({ error: extracted.error });
    return;
  }

  let savedKey: string | null = null;
  try {
    const saved = await storage.save(actor.id, extracted.buffer, extracted.mimeType);
    savedKey = saved.storageKey;

    const result = await repo.withTransaction(async (tx) => {
      const existing = await tx.findUserById(actor.id);
      if (!existing) {
        throw new ProfileRouteError(404, 'User account not found.');
      }

      const previousKey = existing.profilePhotoPath ?? null;
      const nowIso = new Date().toISOString();
      const nextUser: StoredUserRecord = {
        ...existing,
        profilePhotoPath: saved.storageKey,
        profilePhotoMime: saved.mimeType,
        profilePhotoUpdatedAt: nowIso,
      };

      await tx.updateUser(nextUser);
      await tx.insertAuditLog(
        buildAuditLog({
          user: nextUser,
          action: 'PROFILE_PHOTO_UPDATED',
          module: 'USER_PROFILE',
          recordType: 'User',
          recordId: existing.id,
          description: previousKey
            ? `${nextUser.name} replaced their profile photo (${saved.mimeType}, ${Math.max(1, Math.round(saved.sizeBytes / 1024))} KB).`
            : `${nextUser.name} uploaded a profile photo (${saved.mimeType}, ${Math.max(1, Math.round(saved.sizeBytes / 1024))} KB).`,
          previousValues: { hasPhoto: Boolean(previousKey) },
          newValues: { hasPhoto: true, mimeType: saved.mimeType, sizeBytes: saved.sizeBytes },
          success: true,
          ipAddress: ip,
        }),
      );

      return { user: sanitizeUser(nextUser), previousKey };
    });

    if (result.previousKey && result.previousKey !== savedKey) {
      await storage.remove(result.previousKey);
    }

    res.json({
      user: result.user,
      photoUrl: result.user.profilePhotoUrl,
      photoStorage: storage.getStatus(),
    });
  } catch (err) {
    if (savedKey) {
      await storage.remove(savedKey);
    }
    if (err instanceof ProfileRouteError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error('Profile photo upload error:', err);
    res.status(500).json({ error: 'Unable to save profile photo.' });
  }
});

async function serveOwnProfilePhoto(req: AuthenticatedRequest, res: import('express').Response) {
  const actor = req.authUser!;
  const requestedUserId = req.params.userId ? String(req.params.userId) : actor.id;

  if (requestedUserId !== actor.id) {
    await getRepository().appendAuditLog(
      buildAuditLog({
        user: actor,
        action: 'ACCESS_DENIED',
        module: 'USER_PROFILE',
        recordType: 'ProfilePhoto',
        recordId: requestedUserId,
        description: `Blocked unauthorized attempt by ${actor.name} to access another account's profile photo.`,
        success: false,
        reason: 'Cross-account profile photo access denied',
        ipAddress: getClientIp(req),
      }),
    );
    res.status(403).json({ error: 'Forbidden: You can only access your own profile photo.' });
    return;
  }

  try {
    const repo = getRepository();
    const user = await repo.withTransaction(async (tx) => tx.findUserById(actor.id));
    if (!user || !user.profilePhotoPath) {
      res.status(404).json({ error: 'No profile photo uploaded.' });
      return;
    }

    const bytes = await getProfilePhotoStorage().read(user.profilePhotoPath);
    if (!bytes) {
      res.status(404).json({ error: 'Profile photo file not found.' });
      return;
    }

    res.setHeader('Content-Type', user.profilePhotoMime || 'image/jpeg');
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(bytes);
  } catch (err) {
    console.error('Serve profile photo error:', err);
    res.status(500).json({ error: 'Unable to load profile photo.' });
  }
}

router.get('/profile/photo', requireAuth, serveOwnProfilePhoto);
router.get('/profile/photo/:userId', requireAuth, serveOwnProfilePhoto);

router.delete('/profile/photo', requireAuth, async (req: AuthenticatedRequest, res) => {
  const actor = req.authUser!;
  const repo = getRepository();
  const storage = getProfilePhotoStorage();
  const ip = getClientIp(req);

  try {
    const result = await repo.withTransaction(async (tx) => {
      const existing = await tx.findUserById(actor.id);
      if (!existing) {
        throw new ProfileRouteError(404, 'User account not found.');
      }

      const previousKey = existing.profilePhotoPath ?? null;
      const nextUser: StoredUserRecord = {
        ...existing,
        profilePhotoPath: null,
        profilePhotoMime: null,
        profilePhotoUpdatedAt: null,
      };

      await tx.updateUser(nextUser);
      if (previousKey) {
        await tx.insertAuditLog(
          buildAuditLog({
            user: nextUser,
            action: 'PROFILE_PHOTO_REMOVED',
            module: 'USER_PROFILE',
            recordType: 'User',
            recordId: existing.id,
            description: `${nextUser.name} removed their custom profile photo and restored the default avatar.`,
            previousValues: { hasPhoto: true },
            newValues: { hasPhoto: false },
            success: true,
            ipAddress: ip,
          }),
        );
      }

      return { user: sanitizeUser(nextUser), previousKey };
    });

    if (result.previousKey) {
      await storage.remove(result.previousKey);
    }

    res.json({ user: result.user });
  } catch (err) {
    if (err instanceof ProfileRouteError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error('Remove profile photo error:', err);
    res.status(500).json({ error: 'Unable to remove profile photo.' });
  }
});

router.get('/profile/activity', requireAuth, async (req: AuthenticatedRequest, res) => {
  const actor = req.authUser!;
  const repo = getRepository();
  try {
    const activity = await repo.withTransaction(async (tx) => {
      const logs = await tx.listAuditLogs(500);
      const own: ProfileActivityItem[] = logs
        .filter(
          (log) =>
            log.userId === actor.id &&
            PROFILE_ACTIVITY_ACTIONS.has(log.action),
        )
        .slice(0, 50)
        .map((log) => ({
          id: log.id,
          auditCode: log.auditCode,
          timestamp: log.timestamp,
          action: log.action,
          module: log.module,
          description: log.description,
          success: log.success,
          ipAddress: log.ipAddress,
        }));
      return own;
    });
    res.json({ activity });
  } catch (err) {
    console.error('Profile activity error:', err);
    res.status(500).json({ error: 'Unable to load profile activity.' });
  }
});

export default router;
