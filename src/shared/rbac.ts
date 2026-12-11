import type { AccountStatus, PermissionKey, UserRecord, UserRole } from './types.ts';

export const ALL_PERMISSIONS: PermissionKey[] = [
  'dashboard.view',
  'seminars.view',
  'seminars.manage',
  'leads.convert',
  'patients.view',
  'patients.manage',
  'patients.archive',
  'eecp.view',
  'eecp.manage',
  'eecp.complete_session',
  'eecp.correct_session',
  'appointments.view',
  'appointments.manage',
  'payments.view',
  'payments.create',
  'payments.verify',
  'payments.refund',
  'providers.view',
  'providers.manage',
  'expenses.view',
  'expenses.create',
  'expenses.approve',
  'staff.view',
  'staff.manage',
  'staff.view_salary',
  'users.manage',
  'admin.manage_system_admins',
  'audit.view',
  'reports.view',
  'settings.manage',
  'backup.manage',
  'demo.reset',
];

export const ROLE_DEFAULT_PERMISSIONS: Record<UserRole, PermissionKey[]> = {
  MAIN_ADMIN: [...ALL_PERMISSIONS],
  SYSTEM_ADMIN: ALL_PERMISSIONS.filter((p) => p !== 'demo.reset' && p !== 'admin.manage_system_admins'),
  CLINIC_MANAGER: [
    'dashboard.view',
    'seminars.view',
    'seminars.manage',
    'leads.convert',
    'patients.view',
    'patients.manage',
    'patients.archive',
    'eecp.view',
    'eecp.manage',
    'eecp.complete_session',
    'eecp.correct_session',
    'appointments.view',
    'appointments.manage',
    'payments.view',
    'payments.create',
    'payments.verify',
    'providers.view',
    'expenses.view',
    'expenses.create',
    'expenses.approve',
    'staff.view',
    'staff.manage',
    'audit.view',
    'reports.view',
  ],
  RECEPTIONIST: [
    'dashboard.view',
    'seminars.view',
    'seminars.manage',
    'leads.convert',
    'patients.view',
    'patients.manage',
    'appointments.view',
    'appointments.manage',
    'payments.view',
    'payments.create',
    'providers.view',
    'eecp.view',
  ],
  ACCOUNTANT: [
    'dashboard.view',
    'patients.view',
    'eecp.view',
    'payments.view',
    'payments.create',
    'payments.verify',
    'payments.refund',
    'providers.view',
    'providers.manage',
    'expenses.view',
    'expenses.create',
    'expenses.approve',
    'staff.view',
    'staff.view_salary',
    'reports.view',
    'audit.view',
  ],
  DOCTOR: [
    'dashboard.view',
    'patients.view',
    'patients.manage',
    'eecp.view',
    'eecp.manage',
    'eecp.complete_session',
    'appointments.view',
    'appointments.manage',
    'seminars.view',
  ],
  EECP_OPERATOR: [
    'dashboard.view',
    'patients.view',
    'eecp.view',
    'eecp.complete_session',
    'appointments.view',
    'appointments.manage',
  ],
};

export const ROLE_LABELS: Record<UserRole, string> = {
  MAIN_ADMIN: 'Main Admin (Owner)',
  SYSTEM_ADMIN: 'System Admin',
  CLINIC_MANAGER: 'Clinic Manager',
  RECEPTIONIST: 'Receptionist',
  ACCOUNTANT: 'Accountant',
  DOCTOR: 'Doctor',
  EECP_OPERATOR: 'EECP Operator',
};

export function hasPermission(user: Pick<UserRecord, 'role' | 'permissions' | 'isMainAdmin' | 'status'>, permission: PermissionKey): boolean {
  if (user.status !== 'Active') return false;
  if (user.isMainAdmin || user.role === 'MAIN_ADMIN') return true;
  return user.permissions.includes(permission);
}

/**
 * Enforces strict Main Admin ownership-level protection rules:
 * - No other admin may delete, deactivate, suspend, demote, lock out, or strip permissions of the Main Admin.
 * - Cannot remove or demote the last active Main Admin.
 * - Only Main Admin can create/demote System Admins or perform ownership-level modifications.
 */
export function assertUserModificationAllowed(params: {
  actor: Pick<UserRecord, 'id' | 'role' | 'isMainAdmin' | 'permissions'>;
  target: Pick<UserRecord, 'id' | 'role' | 'isMainAdmin' | 'status' | 'permissions'>;
  allUsers: Pick<UserRecord, 'id' | 'role' | 'isMainAdmin' | 'status'>[];
  nextRole?: UserRole;
  nextStatus?: AccountStatus;
  nextPermissions?: PermissionKey[];
  isDelete?: boolean;
}): void {
  const { actor, target, allUsers, nextRole, nextStatus, nextPermissions, isDelete } = params;
  const actorIsMainAdmin = actor.isMainAdmin || actor.role === 'MAIN_ADMIN';
  const targetIsMainAdmin = target.isMainAdmin || target.role === 'MAIN_ADMIN';

  if (targetIsMainAdmin) {
    if (!actorIsMainAdmin) {
      throw new Error(
        'Forbidden: Only the Main Admin (Clinic Owner) can modify the Main Admin account.',
      );
    }
    if (isDelete) {
      throw new Error('Forbidden: The Main Admin account cannot be deleted.');
    }
    if (nextStatus && nextStatus !== 'Active') {
      throw new Error('Forbidden: The Main Admin account cannot be deactivated or suspended.');
    }
    if (nextRole && nextRole !== 'MAIN_ADMIN') {
      const otherActiveMainAdmins = allUsers.filter(
        (u) => u.id !== target.id && (u.isMainAdmin || u.role === 'MAIN_ADMIN') && u.status === 'Active',
      );
      if (otherActiveMainAdmins.length === 0) {
        throw new Error('Forbidden: Cannot demote the last active Main Admin.');
      }
      throw new Error('Forbidden: Ownership transfer or Main Admin demotion is blocked.');
    }
    if (nextPermissions && nextPermissions.length < ALL_PERMISSIONS.length) {
      throw new Error('Forbidden: Cannot remove permissions from the Main Admin account.');
    }
  }

  // Only Main Admin can promote someone to MAIN_ADMIN or modify SYSTEM_ADMIN role assignments unless authorized
  if (nextRole === 'MAIN_ADMIN' && !targetIsMainAdmin) {
    throw new Error('Forbidden: Ownership transfer to another account is restricted.');
  }

  if (
    (target.role === 'SYSTEM_ADMIN' || nextRole === 'SYSTEM_ADMIN') &&
    !actorIsMainAdmin &&
    !actor.permissions.includes('admin.manage_system_admins')
  ) {
    throw new Error('Forbidden: Only the Main Admin may manage System Admin accounts.');
  }
}
