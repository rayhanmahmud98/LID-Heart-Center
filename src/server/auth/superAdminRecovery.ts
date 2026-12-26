import crypto from 'node:crypto';
import { hashPassword } from '../crypto.ts';
import { buildAuditLog } from '../middleware/auth.ts';
import type { IClinicRepository } from '../store/types.ts';
import { normalizeEmail, validateNewPasswordPolicy } from '../../shared/profileRules.ts';
import { isSuperAdmin } from '../../shared/rbac.ts';

export interface SuperAdminRecoveryResult {
  userId: string;
  userCode: string;
  email: string;
  name: string;
  recoveredAt: string;
}

/**
 * Authorized server-side Super Admin password recovery procedure.
 *
 * Security invariants:
 * - Never callable over a public HTTP endpoint.
 * - Verifies that exactly one legitimate, active, already-claimed SUPER_ADMIN exists.
 * - Enforces strong password policy and confirmation match.
 * - Updates password hash using existing scrypt hashing inside a single transaction.
 * - Clears must_change_password, revokes all active sessions, and writes an immutable audit log.
 * - Never logs, returns, or exposes plaintext passwords or password hashes.
 */
export async function recoverSuperAdminPassword(params: {
  repo: IClinicRepository;
  newPassword: string;
  confirmPassword: string;
  expectedEmail?: string;
  reason?: string;
  operatorLabel?: string;
}): Promise<SuperAdminRecoveryResult> {
  if (!params.newPassword) {
    throw new Error('New password is required.');
  }
  if (params.newPassword !== params.confirmPassword) {
    throw new Error('New password and confirmation password do not match.');
  }
  const policyError = validateNewPasswordPolicy(params.newPassword);
  if (policyError) {
    throw new Error(policyError);
  }

  const normalizedExpectedEmail = params.expectedEmail?.trim()
    ? normalizeEmail(params.expectedEmail)
    : null;
  const reason =
    params.reason?.trim() || 'Authorized server-side Super Admin password recovery';
  const operatorLabel = params.operatorLabel?.trim() || 'SERVER_CLI_OPERATOR';

  return params.repo.withTransaction(async (tx) => {
    await tx.acquireSuperAdminSetupLock();

    const allUsers = await tx.listUsers();
    const superAdmins = allUsers.filter((u) => isSuperAdmin(u) || u.role === 'SUPER_ADMIN');

    if (superAdmins.length === 0) {
      throw new Error('Recovery aborted: No Super Admin account exists in the database.');
    }
    if (superAdmins.length > 1) {
      throw new Error(
        `Recovery aborted: Expected exactly 1 Super Admin account, found ${superAdmins.length}. Manual database inspection required.`,
      );
    }

    const owner = superAdmins[0];
    if (!owner.isMainAdmin || owner.role !== 'SUPER_ADMIN') {
      throw new Error(
        'Recovery aborted: Account integrity check failed (owner must have role SUPER_ADMIN and is_main_admin = TRUE).',
      );
    }
    if (owner.status !== 'Active') {
      throw new Error(
        `Recovery aborted: Super Admin account status is "${owner.status}". Only an Active Super Admin can be recovered.`,
      );
    }
    if (!owner.passwordHash) {
      throw new Error(
        'Recovery aborted: Super Admin account has not completed initial setup yet. Use the First-Run Super Admin Setup screen instead.',
      );
    }
    if (normalizedExpectedEmail && normalizeEmail(owner.email) !== normalizedExpectedEmail) {
      throw new Error(
        'Recovery aborted: Provided --email does not match the registered Super Admin email address.',
      );
    }

    const nowIso = new Date().toISOString();
    await tx.updateUser({
      ...owner,
      passwordHash: hashPassword(params.newPassword),
      mustChangePassword: false,
    });
    await tx.revokeUserSessions(owner.id);

    await tx.insertAuditLog(
      buildAuditLog({
        user: { id: owner.id, name: operatorLabel, role: 'SYSTEM_RECOVERY' as never },
        action: 'SUPER_ADMIN_SERVER_RECOVERY',
        module: 'Auth',
        recordType: 'User',
        recordId: owner.id,
        description: `Authorized server-side password recovery completed for Super Admin ${owner.userCode} (${owner.email}). All active sessions revoked.`,
        success: true,
        reason,
        ipAddress: 'server-local',
      }),
    );

    await tx.insertAuditLog(
      buildAuditLog({
        user: { id: owner.id, name: operatorLabel, role: 'SYSTEM_RECOVERY' as never },
        action: 'SESSION_REVOKED',
        module: 'Auth',
        recordType: 'UserSession',
        recordId: owner.id,
        description: `All active sessions revoked for ${owner.name} (${owner.userCode}) following server-side recovery.`,
        success: true,
        reason,
        ipAddress: 'server-local',
      }),
    );

    await tx.insertRecoveryEvent({
      id: `rev-${crypto.randomUUID()}`,
      userId: owner.id,
      email: owner.email,
      eventType: 'SUPER_ADMIN_SERVER_RECOVERY',
      success: true,
      ipAddress: 'server-local',
      reason,
      createdAt: nowIso,
    });

    return {
      userId: owner.id,
      userCode: owner.userCode,
      email: owner.email,
      name: owner.name,
      recoveredAt: nowIso,
    };
  });
}
