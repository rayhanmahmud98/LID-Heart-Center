import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { hashPassword } from '../crypto.ts';
import {
  buildAuditLog,
  getClientIp,
  requireAnyPermission,
  requireAuth,
  requirePermission,
  requirePrimarySuperAdmin,
  sanitizeUser,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { getRepository } from '../store/index.ts';
import { nextSequenceFromCodes } from '../../shared/date.ts';
import { bdtToPaisa } from '../../shared/money.ts';
import { normalizeEmail, validateNewPasswordPolicy } from '../../shared/profileRules.ts';
import {
  ALL_PERMISSIONS,
  assertPermissionAssignmentAllowed,
  assertUserModificationAllowed,
  canResetUserPassword,
  getDefaultPermissionsForRole,
  hasPermission,
  isPrimarySuperAdmin,
  isSecondarySuperAdmin,
  isSuperAdmin,
  normalizePermissions,
  PERMISSION_GROUPS,
  ROLE_DEFAULT_PERMISSIONS,
  SUPER_ADMIN_ONLY_PERMISSIONS,
  toCanonicalRole,
} from '../../shared/rbac.ts';
import type { AuditLog, PermissionKey } from '../../shared/types.ts';
import {
  secondarySuperAdminCreateSchema,
  staffCreateSchema,
  userCreateSchema,
} from '../../shared/validation.ts';

class GuardBlockedError extends Error {
  auditEvent: AuditLog;
  constructor(message: string, auditEvent: AuditLog) {
    super(message);
    this.auditEvent = auditEvent;
  }
}

const router = Router();

const userUpdateSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  phone: z.string().trim().min(6).max(20).optional(),
  role: z.enum(['SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EMPLOYEE']).optional(),
  status: z.enum(['Active', 'Inactive', 'Suspended']).optional(),
  permissions: z.array(z.string()).optional(),
});

const resetPasswordSchema = z.object({
  newPassword: z.string().min(8, 'Password must be at least 8 characters').max(128),
  confirmPassword: z.string().optional(),
});

router.get('/staff', requireAuth, requirePermission('staff.view', 'Staff'), async (req: AuthenticatedRequest, res) => {
  try {
    const repo = getRepository();
    const canViewSalary = hasPermission(req.authUser!, 'staff.view_salary');
    const staff = await repo.withTransaction(async (tx) => tx.listStaff());

    const sanitized = staff.map((s) => {
      if (canViewSalary) return s;
      const { salaryPaisa: _hidden, ...rest } = s;
      return rest;
    });

    res.json({ staff: sanitized, canViewSalary });
  } catch (err) {
    console.error('Staff list error:', err);
    res.status(500).json({ error: 'Unable to load staff profiles.' });
  }
});

router.post('/staff', requireAuth, requirePermission('staff.manage', 'Staff'), async (req: AuthenticatedRequest, res) => {
  const parsed = staffCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid staff input' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;
  try {
    const created = await repo.withTransaction(async (tx) => {
      const existing = await tx.listStaff();
      const seq = nextSequenceFromCodes(existing.map((s) => s.staffCode));
      const canSetSalary = hasPermission(actor, 'staff.view_salary');
      const profile = {
        id: `stf-${crypto.randomUUID().slice(0, 8)}`,
        staffCode: `STF-${String(seq).padStart(3, '0')}`,
        userId: parsed.data.userId ?? null,
        name: parsed.data.name,
        phone: parsed.data.phone,
        email: parsed.data.email,
        department: parsed.data.department,
        designation: parsed.data.designation,
        joiningDate: parsed.data.joiningDate,
        employmentStatus: parsed.data.employmentStatus,
        salaryPaisa: canSetSalary ? bdtToPaisa(parsed.data.salaryBdt) : 0,
        notes: parsed.data.notes,
        createdAt: new Date().toISOString(),
      };
      await tx.insertStaff(profile);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'STAFF_CREATE',
          module: 'Staff',
          recordType: 'StaffProfile',
          recordId: profile.id,
          description: `Added staff profile ${profile.name} (${profile.staffCode}).`,
          newValues: { name: profile.name, department: profile.department, designation: profile.designation },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return profile;
    });
    const canViewSalary = hasPermission(actor, 'staff.view_salary');
    if (!canViewSalary) {
      const { salaryPaisa: _hidden, ...safe } = created;
      res.status(201).json({ staff: safe });
      return;
    }
    res.status(201).json({ staff: created });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create staff profile.' });
  }
});

router.patch('/staff/:id', requireAuth, requirePermission('staff.manage', 'Staff'), async (req: AuthenticatedRequest, res) => {
  const parsed = staffCreateSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid staff update' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;
  try {
    const updated = await repo.withTransaction(async (tx) => {
      const existing = await tx.findStaffById(String(req.params.id));
      if (!existing) throw new Error('Staff profile not found.');
      const canEditSalary = hasPermission(actor, 'staff.view_salary');

      const next = {
        ...existing,
        name: parsed.data.name ?? existing.name,
        phone: parsed.data.phone ?? existing.phone,
        email: parsed.data.email !== undefined ? parsed.data.email : existing.email,
        department: parsed.data.department ?? existing.department,
        designation: parsed.data.designation ?? existing.designation,
        joiningDate: parsed.data.joiningDate ?? existing.joiningDate,
        employmentStatus: parsed.data.employmentStatus ?? existing.employmentStatus,
        salaryPaisa:
          parsed.data.salaryBdt !== undefined && canEditSalary
            ? bdtToPaisa(parsed.data.salaryBdt)
            : existing.salaryPaisa,
        userId: parsed.data.userId !== undefined ? parsed.data.userId : existing.userId,
        notes: parsed.data.notes !== undefined ? parsed.data.notes : existing.notes,
      };
      await tx.updateStaff(next);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'STAFF_UPDATE',
          module: 'Staff',
          recordType: 'StaffProfile',
          recordId: existing.id,
          description: `Updated staff profile ${next.name} (${existing.staffCode}).`,
          previousValues: {
            department: existing.department,
            designation: existing.designation,
            employmentStatus: existing.employmentStatus,
          },
          newValues: {
            department: next.department,
            designation: next.designation,
            employmentStatus: next.employmentStatus,
          },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return next;
    });
    const canViewSalary = hasPermission(actor, 'staff.view_salary');
    if (!canViewSalary) {
      const { salaryPaisa: _hidden, ...safe } = updated;
      res.json({ staff: safe });
      return;
    }
    res.json({ staff: updated });
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Unable to update staff profile.' });
  }
});

router.get('/users', requireAuth, requirePermission('users.view', 'Administration'), async (_req, res) => {
  try {
    const repo = getRepository();
    const data = await repo.withTransaction(async (tx) => {
      const [users, auditLogs] = await Promise.all([tx.listUsers(), tx.listAuditLogs()]);
      return {
        users: users.map(sanitizeUser),
        allPermissions: ALL_PERMISSIONS,
        permissionGroups: PERMISSION_GROUPS,
        roleDefaults: ROLE_DEFAULT_PERMISSIONS,
        recentUserActivity: auditLogs.slice(0, 100),
      };
    });
    res.json(data);
  } catch (err) {
    console.error('Users list error:', err);
    res.status(500).json({ error: 'Unable to load users.' });
  }
});

router.post('/users', requireAuth, requirePermission('users.create', 'Administration'), async (req: AuthenticatedRequest, res) => {
  const parsed = userCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid user data' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;

  try {
    const created = await repo.withTransaction(async (tx) => {
      if (parsed.data.role === 'ADMIN' && !isSuperAdmin(actor)) {
        const msg = 'Forbidden: Only a Super Admin can create Admin accounts.';
        throw new GuardBlockedError(
          msg,
          buildAuditLog({
            user: actor,
            action: 'ACCESS_DENIED',
            module: 'Administration',
            recordType: 'User',
            recordId: 'new_admin',
            description: `Blocked unauthorized attempt to create Admin account (${parsed.data.email}).`,
            success: false,
            reason: msg,
            ipAddress: getClientIp(req),
          }),
        );
      }

      if (parsed.data.permissions) {
        const unknown = parsed.data.permissions.filter(
          (p) => !(ALL_PERMISSIONS as string[]).includes(p),
        );
        if (unknown.length > 0) {
          throw new Error(`Invalid permission key(s): ${unknown.join(', ')}`);
        }
        try {
          assertPermissionAssignmentAllowed(actor, parsed.data.permissions);
        } catch (permErr) {
          const msg = permErr instanceof Error ? permErr.message : 'Forbidden permission assignment';
          throw new GuardBlockedError(
            msg,
            buildAuditLog({
              user: actor,
              action: 'ACCESS_DENIED',
              module: 'Administration',
              recordType: 'User',
              recordId: 'new_user_permissions',
              description: `Blocked unauthorized master-catalog permission grant during user creation (${parsed.data.email}).`,
              success: false,
              reason: msg,
              ipAddress: getClientIp(req),
            }),
          );
        }
      }

      const existing = await tx.listUsers();
      const seq = nextSequenceFromCodes(existing.map((u) => u.userCode));
      const validPermissions = parsed.data.permissions
        ? normalizePermissions(parsed.data.permissions, parsed.data.role)
        : getDefaultPermissionsForRole(parsed.data.role);

      const newUser = {
        id: `usr-${crypto.randomUUID().slice(0, 8)}`,
        userCode: `USR-${String(seq).padStart(3, '0')}`,
        name: parsed.data.name,
        email: normalizeEmail(parsed.data.email),
        phone: parsed.data.phone,
        role: parsed.data.role,
        legacyRole: null,
        permissions: validPermissions,
        isMainAdmin: false,
        status: 'Active' as const,
        passwordHash: hashPassword(parsed.data.password),
        permissionVersion: 1,
        createdAt: new Date().toISOString(),
        lastLogin: null,
      };

      await tx.insertUser(newUser);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'USER_CREATE',
          module: 'Administration',
          recordType: 'User',
          recordId: newUser.id,
          description: `Created user account ${newUser.name} (${newUser.role}).`,
          newValues: { userCode: newUser.userCode, email: newUser.email, role: newUser.role },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return sanitizeUser(newUser);
    });
    res.status(201).json({ user: created });
  } catch (err) {
    if (err instanceof GuardBlockedError) {
      await repo.appendAuditLog(err.auditEvent);
    }
    const msg = err instanceof Error ? err.message : 'Unable to create user.';
    res.status(msg.startsWith('Forbidden') ? 403 : 400).json({ error: msg });
  }
});

router.patch(
  '/users/:id',
  requireAuth,
  requireAnyPermission(['users.edit', 'users.deactivate', 'users.permissions.manage'], 'Administration'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = userUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid user update' });
      return;
    }

    const repo = getRepository();
    const actor = req.authUser!;

    try {
      const updated = await repo.withTransaction(async (tx) => {
        const target = await tx.findUserById(String(req.params.id));
        if (!target) throw new Error('User account not found.');
        const allUsers = await tx.listUsers();

        if (parsed.data.permissions !== undefined && !hasPermission(actor, 'users.permissions.manage')) {
          const msg = 'Forbidden: Missing permission "users.permissions.manage".';
          throw new GuardBlockedError(
            msg,
            buildAuditLog({
              user: actor,
              action: 'ACCESS_DENIED',
              module: 'Administration',
              recordType: 'User',
              recordId: target.id,
              description: `Blocked unauthorized permission update on ${target.name} (${target.role}).`,
              success: false,
              reason: msg,
              ipAddress: getClientIp(req),
            }),
          );
        }

        if (
          parsed.data.status !== undefined &&
          parsed.data.status !== target.status &&
          !hasPermission(actor, 'users.deactivate')
        ) {
          const msg = 'Forbidden: Missing permission "users.deactivate".';
          throw new GuardBlockedError(
            msg,
            buildAuditLog({
              user: actor,
              action: 'ACCESS_DENIED',
              module: 'Administration',
              recordType: 'User',
              recordId: target.id,
              description: `Blocked unauthorized status change on ${target.name} (${target.role}).`,
              success: false,
              reason: msg,
              ipAddress: getClientIp(req),
            }),
          );
        }

        if (
          (parsed.data.name !== undefined ||
            parsed.data.phone !== undefined ||
            parsed.data.role !== undefined) &&
          !hasPermission(actor, 'users.edit')
        ) {
          const msg = 'Forbidden: Missing permission "users.edit".';
          throw new GuardBlockedError(
            msg,
            buildAuditLog({
              user: actor,
              action: 'ACCESS_DENIED',
              module: 'Administration',
              recordType: 'User',
              recordId: target.id,
              description: `Blocked unauthorized user edit on ${target.name} (${target.role}).`,
              success: false,
              reason: msg,
              ipAddress: getClientIp(req),
            }),
          );
        }

        let rawRequestedPermissions: PermissionKey[] | undefined;
        if (parsed.data.permissions !== undefined) {
          const unknown = parsed.data.permissions.filter(
            (p) => !(ALL_PERMISSIONS as string[]).includes(p),
          );
          if (unknown.length > 0) {
            throw new Error(`Invalid permission key(s): ${unknown.join(', ')}`);
          }
          rawRequestedPermissions = parsed.data.permissions as PermissionKey[];
        }

        try {
          assertUserModificationAllowed({
            actor,
            target,
            allUsers,
            nextRole: parsed.data.role,
            nextStatus: parsed.data.status,
            nextPermissions: parsed.data.permissions,
          });
        } catch (guardErr) {
          const reason = guardErr instanceof Error ? guardErr.message : 'Protected account';
          const isProtectedOwnerEvent = isPrimarySuperAdmin(target) || isSecondarySuperAdmin(target);
          throw new GuardBlockedError(
            reason,
            buildAuditLog({
              user: actor,
              action: isProtectedOwnerEvent ? 'MAIN_ADMIN_PROTECTION_BLOCKED' : 'ACCESS_DENIED',
              module: 'Administration',
              recordType: 'User',
              recordId: target.id,
              description: `Blocked unauthorized modification attempt on ${target.name} (${target.role}).`,
              success: false,
              reason,
              ipAddress: getClientIp(req),
            }),
          );
        }

        const nextRole = parsed.data.role ?? toCanonicalRole(target.role);
        const nextStatus = parsed.data.status ?? target.status;
        const prevPermissions = normalizePermissions(target.permissions, target.role);
        const prevOwnerCatalogPerms = prevPermissions.filter((p) =>
          SUPER_ADMIN_ONLY_PERMISSIONS.has(p),
        );

        let nextPermissions: PermissionKey[];
        if (rawRequestedPermissions !== undefined) {
          nextPermissions = normalizePermissions(rawRequestedPermissions, nextRole);
        } else if (parsed.data.role && parsed.data.role !== toCanonicalRole(target.role)) {
          const roleDefaults = getDefaultPermissionsForRole(nextRole);
          // Do not silently strip Primary-granted owner-catalog permissions when role changes without explicit permissions.
          const merged =
            prevOwnerCatalogPerms.length > 0
              ? Array.from(new Set([...roleDefaults, ...prevOwnerCatalogPerms]))
              : roleDefaults;
          nextPermissions = normalizePermissions(merged, nextRole);
        } else {
          nextPermissions = normalizePermissions(target.permissions, nextRole);
        }

        // Enforce owner-catalog delegation authority on computed nextPermissions (covers role-change path too).
        try {
          assertPermissionAssignmentAllowed(actor, nextPermissions, prevPermissions);
        } catch (permErr) {
          const reason = permErr instanceof Error ? permErr.message : 'Forbidden permission assignment';
          throw new GuardBlockedError(
            reason,
            buildAuditLog({
              user: actor,
              action: 'ACCESS_DENIED',
              module: 'Administration',
              recordType: 'User',
              recordId: target.id,
              description: `Blocked unauthorized owner-catalog permission change on ${target.name} (${target.role}).`,
              success: false,
              reason,
              ipAddress: getClientIp(req),
            }),
          );
        }

        const prevPermSet = new Set(prevPermissions);
        const nextPermSet = new Set(nextPermissions);
        const addedPermissions = nextPermissions.filter((p) => !prevPermSet.has(p));
        const removedPermissions = prevPermissions.filter((p) => !nextPermSet.has(p));
        const accessChanged =
          nextRole !== toCanonicalRole(target.role) ||
          nextStatus !== target.status ||
          addedPermissions.length > 0 ||
          removedPermissions.length > 0;

        const nextPermissionVersion = accessChanged
          ? (target.permissionVersion ?? 1) + 1
          : (target.permissionVersion ?? 1);

        const next = {
          ...target,
          name: parsed.data.name ?? target.name,
          phone: parsed.data.phone ?? target.phone,
          role: nextRole,
          status: nextStatus,
          permissions: nextPermissions,
          permissionVersion: nextPermissionVersion,
        };

        await tx.updateUser(next);

        if (next.status !== 'Active') {
          await tx.revokeUserSessions(next.id);
        }

        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action:
              addedPermissions.length > 0 || removedPermissions.length > 0
                ? 'USER_PERMISSIONS_UPDATE'
                : 'USER_UPDATE',
            module: 'Administration',
            recordType: 'User',
            recordId: target.id,
            description: `Updated user ${next.name} (${next.role}, status: ${next.status}, +${addedPermissions.length}/-${removedPermissions.length} permissions, v${nextPermissionVersion}).`,
            previousValues: {
              role: target.role,
              status: target.status,
              permissions: prevPermissions,
              permissionVersion: target.permissionVersion ?? 1,
            },
            newValues: {
              role: next.role,
              status: next.status,
              permissions: nextPermissions,
              addedPermissions,
              removedPermissions,
              permissionVersion: nextPermissionVersion,
            },
            success: true,
            ipAddress: getClientIp(req),
          }),
        );
        return sanitizeUser(next);
      });

      res.json({ user: updated });
    } catch (err) {
      if (err instanceof GuardBlockedError) {
        await repo.appendAuditLog(err.auditEvent);
      }
      const msg = err instanceof Error ? err.message : 'Unable to update user.';
      res.status(msg.startsWith('Forbidden') ? 403 : 400).json({ error: msg });
    }
  },
);

router.post('/users/:id/reset-password', requireAuth, requirePermission('users.edit', 'Administration'), async (req: AuthenticatedRequest, res) => {
  const parsed = resetPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid password' });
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

  try {
    await repo.withTransaction(async (tx) => {
      const target = await tx.findUserById(String(req.params.id));
      if (!target) throw new Error('User not found.');

      if (target.id === actor.id) {
        const msg =
          'Forbidden: You cannot reset your own password through administrative reset. Use My Profile to change your password.';
        throw new GuardBlockedError(
          msg,
          buildAuditLog({
            user: actor,
            action: 'ACCESS_DENIED',
            module: 'Administration',
            recordType: 'User',
            recordId: target.id,
            description: `Blocked self-service administrative password reset attempt by ${actor.name}.`,
            success: false,
            reason: msg,
            ipAddress: ip,
          }),
        );
      }

      if (isPrimarySuperAdmin(target)) {
        const msg =
          'Forbidden: Primary Super Admin password cannot be reset by another user. Use authorized server-side recovery.';
        throw new GuardBlockedError(
          msg,
          buildAuditLog({
            user: actor,
            action: 'MAIN_ADMIN_PROTECTION_BLOCKED',
            module: 'Administration',
            recordType: 'User',
            recordId: target.id,
            description: `Blocked unauthorized password reset attempt on Primary Super Admin ${target.name}.`,
            success: false,
            reason: msg,
            ipAddress: ip,
          }),
        );
      }

      if (!canResetUserPassword(actor, target)) {
        const msg = isSecondarySuperAdmin(target)
          ? 'Forbidden: Only the Primary Super Admin may reset a Secondary Super Admin password.'
          : toCanonicalRole(actor.role) === 'ADMIN'
            ? 'Forbidden: Only a Super Admin may reset Admin account passwords.'
            : 'Forbidden: Your role does not have permission to reset staff passwords.';
        throw new GuardBlockedError(
          msg,
          buildAuditLog({
            user: actor,
            action: 'ACCESS_DENIED',
            module: 'Administration',
            recordType: 'User',
            recordId: target.id,
            description: `Blocked unauthorized password reset attempt by ${actor.name} (${actor.role}) on ${target.name} (${target.role}).`,
            success: false,
            reason: msg,
            ipAddress: ip,
          }),
        );
      }

      await tx.updateUser({
        ...target,
        passwordHash: hashPassword(parsed.data.newPassword),
        mustChangePassword: true,
        permissionVersion: (target.permissionVersion ?? 1) + 1,
      });
      await tx.revokeUserSessions(target.id);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'USER_PASSWORD_RESET',
          module: 'Administration',
          recordType: 'User',
          recordId: target.id,
          description: `Reset password for user ${target.name} (${target.userCode}) and flagged account for mandatory password change.`,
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
          recordId: target.id,
          description: `All active sessions revoked for ${target.name} (${target.userCode}) after administrative password reset.`,
          success: true,
          ipAddress: ip,
        }),
      );
    });
    res.json({ ok: true, mustChangePassword: true });
  } catch (err) {
    if (err instanceof GuardBlockedError) {
      await repo.appendAuditLog(err.auditEvent);
    }
    const msg = err instanceof Error ? err.message : 'Unable to reset password.';
    res.status(msg.startsWith('Forbidden') ? 403 : 400).json({ error: msg });
  }
});

router.delete('/users/:id', requireAuth, requirePermission('users.deactivate', 'Administration'), async (req: AuthenticatedRequest, res) => {
  const repo = getRepository();
  const actor = req.authUser!;
  try {
    await repo.withTransaction(async (tx) => {
      const target = await tx.findUserById(String(req.params.id));
      if (!target) throw new Error('User not found.');
      const allUsers = await tx.listUsers();
      try {
        assertUserModificationAllowed({
          actor,
          target,
          allUsers,
          isDelete: true,
        });
      } catch (guardErr) {
        const reason = guardErr instanceof Error ? guardErr.message : 'Protected account';
        const isProtectedOwnerEvent = isPrimarySuperAdmin(target) || isSecondarySuperAdmin(target);
        throw new GuardBlockedError(
          reason,
          buildAuditLog({
            user: actor,
            action: isProtectedOwnerEvent ? 'MAIN_ADMIN_PROTECTION_BLOCKED' : 'ACCESS_DENIED',
            module: 'Administration',
            recordType: 'User',
            recordId: target.id,
            description: `Blocked unauthorized deletion/deactivation attempt on ${target.name} (${target.role}).`,
            success: false,
            reason,
            ipAddress: getClientIp(req),
          }),
        );
      }
      await tx.updateUser({
        ...target,
        status: 'Inactive',
        permissionVersion: (target.permissionVersion ?? 1) + 1,
      });
      await tx.revokeUserSessions(target.id);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'USER_DEACTIVATE',
          module: 'Administration',
          recordType: 'User',
          recordId: target.id,
          description: `Deactivated user ${target.name} instead of hard deletion to preserve audit history.`,
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
    });
    res.json({ ok: true });
  } catch (err) {
    if (err instanceof GuardBlockedError) {
      await repo.appendAuditLog(err.auditEvent);
    }
    const msg = err instanceof Error ? err.message : 'Unable to delete user.';
    res.status(msg.startsWith('Forbidden') ? 403 : 400).json({ error: msg });
  }
});

// =========================================================================
// Primary Super Admin Exclusive: Secondary Super Admin Lifecycle Management
// =========================================================================

const superAdminReasonSchema = z.object({
  reason: z.string().trim().max(400).optional(),
});

router.post(
  '/super-admins',
  requireAuth,
  requirePrimarySuperAdmin('Administration'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = secondarySuperAdminCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid Secondary Super Admin data.' });
      return;
    }
    if (parsed.data.password !== parsed.data.confirmPassword) {
      res.status(400).json({ error: 'Password and confirmation password do not match.' });
      return;
    }
    const policyError = validateNewPasswordPolicy(parsed.data.password);
    if (policyError) {
      res.status(400).json({ error: policyError });
      return;
    }

    const repo = getRepository();
    const actor = req.authUser!;
    const email = normalizeEmail(parsed.data.email);
    const ip = getClientIp(req);

    try {
      const created = await repo.withTransaction(async (tx) => {
        // Serialize concurrent Super Admin creation requests cleanly
        await tx.acquireSuperAdminSetupLock();

        const existingByEmail = await tx.findUserByEmail(email);
        if (existingByEmail) {
          throw new Error('This email address is already registered to another account.');
        }

        const allUsers = await tx.listUsers();
        const seq = nextSequenceFromCodes(allUsers.map((u) => u.userCode));
        const newUser = {
          id: `usr-${crypto.randomUUID().slice(0, 8)}`,
          userCode: `USR-${String(seq).padStart(3, '0')}`,
          name: parsed.data.name,
          email,
          phone: parsed.data.phone,
          role: 'SUPER_ADMIN' as const,
          legacyRole: null,
          permissions: [...ALL_PERMISSIONS],
          isMainAdmin: false,
          status: 'Active' as const,
          passwordHash: hashPassword(parsed.data.password),
          mustChangePassword: false,
          permissionVersion: 1,
          createdAt: new Date().toISOString(),
          lastLogin: null,
        };

        await tx.insertUser(newUser);
        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action: 'SECONDARY_SUPER_ADMIN_CREATE',
            module: 'Administration',
            recordType: 'User',
            recordId: newUser.id,
            description: `Primary Super Admin ${actor.name} created Secondary Super Admin ${newUser.name} (${newUser.email}, ${newUser.userCode}).`,
            newValues: {
              userCode: newUser.userCode,
              email: newUser.email,
              role: newUser.role,
              isMainAdmin: false,
              status: newUser.status,
            },
            success: true,
            ipAddress: ip,
          }),
        );
        return sanitizeUser(newUser);
      });

      res.status(201).json({ user: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to create Secondary Super Admin.';
      res.status(msg.includes('already registered') ? 409 : 400).json({ error: msg });
    }
  },
);

router.patch(
  '/super-admins/:id/deactivate',
  requireAuth,
  requirePrimarySuperAdmin('Administration'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = superAdminReasonSchema.safeParse(req.body ?? {});
    const reason = parsed.success && parsed.data.reason ? parsed.data.reason : 'Deactivated by Primary Super Admin';
    const repo = getRepository();
    const actor = req.authUser!;
    const ip = getClientIp(req);

    try {
      const updated = await repo.withTransaction(async (tx) => {
        await tx.acquireSuperAdminSetupLock();
        const target = await tx.findUserById(String(req.params.id));
        if (!target) throw new Error('Account not found.');

        if (target.id === actor.id || isPrimarySuperAdmin(target)) {
          throw new GuardBlockedError(
            'Forbidden: Primary Super Admin account cannot be deactivated.',
            buildAuditLog({
              user: actor,
              action: 'MAIN_ADMIN_PROTECTION_BLOCKED',
              module: 'Administration',
              recordType: 'User',
              recordId: target.id,
              description: `Blocked attempt to deactivate Primary Super Admin account.`,
              success: false,
              reason: 'Primary Super Admin is protected',
              ipAddress: ip,
            }),
          );
        }

        if (!isSecondarySuperAdmin(target)) {
          throw new Error('Target account is not a Secondary Super Admin.');
        }

        const allUsers = await tx.listUsers();
        const otherActiveSuperAdmins = allUsers.filter(
          (u) => u.id !== target.id && isSuperAdmin(u) && u.status === 'Active',
        );
        if (otherActiveSuperAdmins.length === 0) {
          throw new Error('Forbidden: Cannot deactivate the last active Super Admin.');
        }

        const next = {
          ...target,
          status: 'Inactive' as const,
          permissionVersion: (target.permissionVersion ?? 1) + 1,
        };
        await tx.updateUser(next);
        await tx.revokeUserSessions(target.id);
        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action: 'SECONDARY_SUPER_ADMIN_DEACTIVATE',
            module: 'Administration',
            recordType: 'User',
            recordId: target.id,
            description: `Primary Super Admin ${actor.name} deactivated Secondary Super Admin ${target.name} (${target.email}) and revoked all active sessions.`,
            previousValues: { status: target.status },
            newValues: { status: 'Inactive' },
            reason,
            success: true,
            ipAddress: ip,
          }),
        );
        return sanitizeUser(next);
      });

      res.json({ user: updated });
    } catch (err) {
      if (err instanceof GuardBlockedError) {
        await repo.appendAuditLog(err.auditEvent);
      }
      const msg = err instanceof Error ? err.message : 'Unable to deactivate Secondary Super Admin.';
      res.status(msg.startsWith('Forbidden') ? 403 : 400).json({ error: msg });
    }
  },
);

router.patch(
  '/super-admins/:id/reactivate',
  requireAuth,
  requirePrimarySuperAdmin('Administration'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = superAdminReasonSchema.safeParse(req.body ?? {});
    const reason = parsed.success && parsed.data.reason ? parsed.data.reason : 'Reactivated by Primary Super Admin';
    const repo = getRepository();
    const actor = req.authUser!;
    const ip = getClientIp(req);

    try {
      const updated = await repo.withTransaction(async (tx) => {
        await tx.acquireSuperAdminSetupLock();
        const target = await tx.findUserById(String(req.params.id));
        if (!target) throw new Error('Account not found.');
        if (!isSecondarySuperAdmin(target)) {
          throw new Error('Target account is not a Secondary Super Admin.');
        }

        const next = {
          ...target,
          status: 'Active' as const,
          permissionVersion: (target.permissionVersion ?? 1) + 1,
        };
        await tx.updateUser(next);
        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action: 'SECONDARY_SUPER_ADMIN_REACTIVATE',
            module: 'Administration',
            recordType: 'User',
            recordId: target.id,
            description: `Primary Super Admin ${actor.name} reactivated Secondary Super Admin ${target.name} (${target.email}).`,
            previousValues: { status: target.status },
            newValues: { status: 'Active' },
            reason,
            success: true,
            ipAddress: ip,
          }),
        );
        return sanitizeUser(next);
      });

      res.json({ user: updated });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reactivate Secondary Super Admin.';
      res.status(msg.startsWith('Forbidden') ? 403 : 400).json({ error: msg });
    }
  },
);

export default router;
