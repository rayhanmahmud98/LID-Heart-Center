import type {
  AccountStatus,
  CanonicalUserRole,
  LegacyUserRole,
  PermissionGroup,
  PermissionKey,
  UserRecord,
} from './types.ts';

export const CANONICAL_ROLES: CanonicalUserRole[] = [
  'SUPER_ADMIN',
  'ADMIN',
  'MANAGER',
  'EMPLOYEE',
];

export const ASSIGNABLE_ROLES: Exclude<CanonicalUserRole, 'SUPER_ADMIN'>[] = [
  'ADMIN',
  'MANAGER',
  'EMPLOYEE',
];

export function toCanonicalRole(role: string): CanonicalUserRole {
  switch (role) {
    case 'SUPER_ADMIN':
    case 'MAIN_ADMIN':
      return 'SUPER_ADMIN';
    case 'ADMIN':
    case 'SYSTEM_ADMIN':
      return 'ADMIN';
    case 'MANAGER':
    case 'CLINIC_MANAGER':
      return 'MANAGER';
    case 'EMPLOYEE':
    case 'RECEPTIONIST':
    case 'ACCOUNTANT':
    case 'DOCTOR':
    case 'EECP_OPERATOR':
    default:
      return 'EMPLOYEE';
  }
}

export const PERMISSION_GROUPS: PermissionGroup[] = [
  {
    id: 'users',
    label: 'User Management',
    permissions: [
      { key: 'users.view', label: 'View ERP Users' },
      { key: 'users.create', label: 'Create ERP Users' },
      { key: 'users.edit', label: 'Edit User Roles & Details' },
      { key: 'users.deactivate', label: 'Deactivate / Suspend Users' },
      { key: 'users.permissions.manage', label: 'Manage Granular Permissions' },
    ],
  },
  {
    id: 'patients',
    label: 'Patient Management',
    permissions: [
      { key: 'patients.view', label: 'View Patients & 360° Profiles' },
      { key: 'patients.create', label: 'Register Patients' },
      { key: 'patients.edit', label: 'Edit Patient Records & Notes' },
      { key: 'patients.archive', label: 'Archive Patient Records' },
    ],
  },
  {
    id: 'eecp',
    label: 'EECP Therapy (36-Session v2 & 35-Session v1)',
    permissions: [
      { key: 'eecp.view', label: 'View EECP Treatments & Sessions' },
      { key: 'eecp.create', label: 'Create & Manage EECP Packages' },
      { key: 'eecp.record_session', label: 'Record & Complete EECP Sessions' },
      { key: 'eecp.correct_session', label: 'Correct Completed Sessions' },
      { key: 'eecp.manage_machines', label: 'Manage EECP Machines (Owner)', superAdminOnly: true },
    ],
  },
  {
    id: 'detox',
    label: 'Detox Medicine (20–25 Sessions)',
    permissions: [
      { key: 'detox.view', label: 'View Detox Enrollments & Sessions' },
      { key: 'detox.create', label: 'Create Detox Enrollments' },
      { key: 'detox.edit', label: 'Edit Detox Plans' },
      { key: 'detox.record_session', label: 'Record Detox Sessions' },
      { key: 'detox.correct_session', label: 'Correct Completed Detox Sessions' },
    ],
  },
  {
    id: 'diet',
    label: 'Diet Card & Daily Progress',
    permissions: [
      { key: 'diet.view', label: 'View Diet Cards & Logs' },
      { key: 'diet.create', label: 'Create Patient Diet Cards' },
      { key: 'diet.edit_plan', label: 'Edit Diet Plans & Goals' },
      { key: 'diet.record_daily_log', label: 'Record Daily Adherence Logs' },
      { key: 'diet.review', label: 'Review Diet Card Progress' },
      { key: 'diet.print', label: 'Print Diet Cards' },
    ],
  },
  {
    id: 'doctors',
    label: 'Doctors & Consultation Fees',
    permissions: [
      { key: 'doctors.view', label: 'View Doctors Directory' },
      { key: 'doctors.manage', label: 'Manage Doctors (Owner)', superAdminOnly: true },
      { key: 'doctors.fees.manage', label: 'Manage Consultation & Renewal Fees (Owner)', superAdminOnly: true },
    ],
  },
  {
    id: 'cabins',
    label: 'Cabins & Therapy Suites',
    permissions: [
      { key: 'cabins.view', label: 'View Clinic Cabins' },
      { key: 'cabins.manage', label: 'Manage Cabin Numbers (Owner)', superAdminOnly: true },
    ],
  },
  {
    id: 'appointments',
    label: 'Appointments & Scheduling',
    permissions: [
      { key: 'appointments.view', label: 'View Appointment Schedule' },
      { key: 'appointments.create', label: 'Book Appointments' },
      { key: 'appointments.edit', label: 'Reschedule & Update Appointments' },
      { key: 'appointments.cancel', label: 'Cancel / Mark No-Show Appointments' },
    ],
  },
  {
    id: 'payments',
    label: 'Payments, Installments & Refunds',
    permissions: [
      { key: 'payments.view', label: 'View Payments & Receipts' },
      { key: 'payments.create', label: 'Record Payments & Installments' },
      { key: 'payments.verify', label: 'Verify / Reject Payments & Refunds' },
      { key: 'payments.refund', label: 'Initiate Refund Requests' },
    ],
  },
  {
    id: 'expenses',
    label: 'Expenses & Categories',
    permissions: [
      { key: 'expenses.view', label: 'View Expense Vouchers' },
      { key: 'expenses.create', label: 'Record Expense Vouchers' },
      { key: 'expenses.edit', label: 'Edit Pending / Rejected Expenses' },
      { key: 'expenses.approve', label: 'Approve / Reject Expenses' },
      { key: 'expenses.categories.manage', label: 'Manage Expense Categories (Owner)', superAdminOnly: true },
    ],
  },
  {
    id: 'crm_providers_staff',
    label: 'Seminars, Providers & Staff',
    permissions: [
      { key: 'dashboard.view', label: 'View Clinic Dashboard' },
      { key: 'seminars.view', label: 'View Seminars & Leads' },
      { key: 'seminars.manage', label: 'Manage Seminars & Leads' },
      { key: 'leads.convert', label: 'Convert Leads to Patients' },
      { key: 'providers.view', label: 'View Bank & MFS Providers' },
      { key: 'providers.manage', label: 'Manage Bank & MFS Providers' },
      { key: 'staff.view', label: 'View Staff Directory' },
      { key: 'staff.manage', label: 'Manage Staff Profiles' },
      { key: 'staff.view_salary', label: 'View & Edit Staff Salaries' },
    ],
  },
  {
    id: 'reports',
    label: 'Reports & Exports',
    permissions: [
      { key: 'reports.view', label: 'View Financial & Operational Reports' },
      { key: 'reports.export', label: 'Export Report CSV & Statements' },
    ],
  },
  {
    id: 'administration',
    label: 'Administration & Audit',
    permissions: [
      { key: 'settings.manage', label: 'Manage Operational Clinic Settings' },
      { key: 'backup.manage', label: 'Create & Restore Database Backups' },
      { key: 'audit.view', label: 'View Immutable Audit Logs' },
    ],
  },
];

export const ALL_PERMISSIONS: PermissionKey[] = PERMISSION_GROUPS.flatMap((g) =>
  g.permissions.map((p) => p.key),
);

export const SUPER_ADMIN_ONLY_PERMISSIONS: ReadonlySet<PermissionKey> = new Set(
  PERMISSION_GROUPS.flatMap((g) =>
    g.permissions.filter((p) => p.superAdminOnly).map((p) => p.key),
  ),
);

const ALL_PERMISSION_SET = new Set<string>(ALL_PERMISSIONS);

const ADMIN_PERMISSIONS: PermissionKey[] = ALL_PERMISSIONS.filter(
  (p) => !SUPER_ADMIN_ONLY_PERMISSIONS.has(p),
);

const MANAGER_PERMISSIONS: PermissionKey[] = [
  'dashboard.view',
  'seminars.view',
  'seminars.manage',
  'leads.convert',
  'patients.view',
  'patients.create',
  'patients.edit',
  'patients.archive',
  'eecp.view',
  'eecp.create',
  'eecp.record_session',
  'eecp.correct_session',
  'detox.view',
  'detox.create',
  'detox.edit',
  'detox.record_session',
  'detox.correct_session',
  'diet.view',
  'diet.create',
  'diet.edit_plan',
  'diet.record_daily_log',
  'diet.review',
  'diet.print',
  'doctors.view',
  'cabins.view',
  'appointments.view',
  'appointments.create',
  'appointments.edit',
  'appointments.cancel',
  'payments.view',
  'payments.create',
  'payments.verify',
  'providers.view',
  'expenses.view',
  'expenses.create',
  'expenses.edit',
  'expenses.approve',
  'staff.view',
  'staff.manage',
  'audit.view',
  'reports.view',
  'reports.export',
];

const EMPLOYEE_DEFAULT_PERMISSIONS: PermissionKey[] = [
  'dashboard.view',
  'seminars.view',
  'seminars.manage',
  'leads.convert',
  'patients.view',
  'patients.create',
  'patients.edit',
  'appointments.view',
  'appointments.create',
  'appointments.edit',
  'appointments.cancel',
  'payments.view',
  'payments.create',
  'providers.view',
  'eecp.view',
  'detox.view',
  'diet.view',
  'doctors.view',
  'cabins.view',
];

export const LEGACY_STAFF_PERMISSION_PROFILES: Record<LegacyUserRole, PermissionKey[]> = {
  MAIN_ADMIN: [...ALL_PERMISSIONS],
  SYSTEM_ADMIN: [...ADMIN_PERMISSIONS],
  CLINIC_MANAGER: [...MANAGER_PERMISSIONS],
  RECEPTIONIST: [...EMPLOYEE_DEFAULT_PERMISSIONS],
  ACCOUNTANT: [
    'dashboard.view',
    'patients.view',
    'eecp.view',
    'detox.view',
    'diet.view',
    'doctors.view',
    'cabins.view',
    'payments.view',
    'payments.create',
    'payments.verify',
    'payments.refund',
    'providers.view',
    'providers.manage',
    'expenses.view',
    'expenses.create',
    'expenses.edit',
    'expenses.approve',
    'staff.view',
    'staff.view_salary',
    'reports.view',
    'reports.export',
    'audit.view',
  ],
  DOCTOR: [
    'dashboard.view',
    'patients.view',
    'patients.create',
    'patients.edit',
    'eecp.view',
    'eecp.create',
    'eecp.record_session',
    'detox.view',
    'detox.create',
    'detox.edit',
    'detox.record_session',
    'diet.view',
    'diet.create',
    'diet.edit_plan',
    'diet.record_daily_log',
    'diet.review',
    'diet.print',
    'doctors.view',
    'cabins.view',
    'appointments.view',
    'appointments.create',
    'appointments.edit',
    'appointments.cancel',
    'seminars.view',
  ],
  EECP_OPERATOR: [
    'dashboard.view',
    'patients.view',
    'eecp.view',
    'eecp.record_session',
    'detox.view',
    'detox.record_session',
    'diet.view',
    'diet.record_daily_log',
    'diet.print',
    'doctors.view',
    'cabins.view',
    'appointments.view',
    'appointments.create',
    'appointments.edit',
  ],
};

export const ROLE_DEFAULT_PERMISSIONS: Record<CanonicalUserRole, PermissionKey[]> = {
  SUPER_ADMIN: [...ALL_PERMISSIONS],
  ADMIN: [...ADMIN_PERMISSIONS],
  MANAGER: [...MANAGER_PERMISSIONS],
  EMPLOYEE: [...EMPLOYEE_DEFAULT_PERMISSIONS],
};

export const ROLE_LABELS: Record<CanonicalUserRole, string> = {
  SUPER_ADMIN: 'Super Admin',
  ADMIN: 'Admin',
  MANAGER: 'Manager',
  EMPLOYEE: 'Employee',
};

export function getDefaultPermissionsForRole(
  role: string,
  legacyRole?: string | null,
): PermissionKey[] {
  if (legacyRole && legacyRole in LEGACY_STAFF_PERMISSION_PROFILES) {
    return [...LEGACY_STAFF_PERMISSION_PROFILES[legacyRole as LegacyUserRole]];
  }
  if (role in LEGACY_STAFF_PERMISSION_PROFILES) {
    return [...LEGACY_STAFF_PERMISSION_PROFILES[role as LegacyUserRole]];
  }
  return [...ROLE_DEFAULT_PERMISSIONS[toCanonicalRole(role)]];
}

const LEGACY_PERMISSION_EXPANSIONS: Record<string, PermissionKey[]> = {
  'users.manage': [
    'users.view',
    'users.create',
    'users.edit',
    'users.deactivate',
    'users.permissions.manage',
  ],
  'patients.manage': ['patients.create', 'patients.edit'],
  'eecp.manage': ['eecp.create'],
  'eecp.complete_session': ['eecp.record_session'],
  'appointments.manage': ['appointments.create', 'appointments.edit', 'appointments.cancel'],
};

/**
 * Normalizes raw permission arrays (including legacy v1 permission strings) into valid
 * Phase 2 granular PermissionKey arrays.
 *
 * Explicitly granted master-catalog permissions (SUPER_ADMIN_ONLY_PERMISSIONS) are preserved
 * here so that grants assigned by the Primary Super Admin actually persist and take effect.
 * Assignment authority is enforced server-side by assertPermissionAssignmentAllowed().
 *
 * Legacy auto-additions (expenses.create -> expenses.edit, reports.view -> reports.export)
 * were removed from runtime normalization so explicit revocation of individual permissions works.
 */
export function normalizePermissions(
  rawPermissions: readonly string[] | undefined | null,
  role?: string,
): PermissionKey[] {
  const canonicalRole = role ? toCanonicalRole(role) : 'EMPLOYEE';
  if (canonicalRole === 'SUPER_ADMIN') {
    return [...ALL_PERMISSIONS];
  }

  const out = new Set<PermissionKey>();
  for (const raw of rawPermissions ?? []) {
    if (raw in LEGACY_PERMISSION_EXPANSIONS) {
      for (const expanded of LEGACY_PERMISSION_EXPANSIONS[raw]) {
        out.add(expanded);
      }
      continue;
    }
    if (ALL_PERMISSION_SET.has(raw)) {
      out.add(raw as PermissionKey);
    }
  }

  return ALL_PERMISSIONS.filter((p) => out.has(p));
}

export function isPrimarySuperAdmin(
  user: Pick<UserRecord, 'role' | 'isMainAdmin'> | null | undefined,
): boolean {
  if (!user) return false;
  return Boolean(user.isMainAdmin && toCanonicalRole(user.role) === 'SUPER_ADMIN');
}

export function isSecondarySuperAdmin(
  user: Pick<UserRecord, 'role' | 'isMainAdmin'> | null | undefined,
): boolean {
  if (!user) return false;
  return Boolean(!user.isMainAdmin && toCanonicalRole(user.role) === 'SUPER_ADMIN');
}

export function isSuperAdmin(
  user: Pick<UserRecord, 'role' | 'isMainAdmin'> | null | undefined,
): boolean {
  if (!user) return false;
  return Boolean(user.isMainAdmin || toCanonicalRole(user.role) === 'SUPER_ADMIN');
}

export type AccountTierLabel =
  | 'Primary Super Admin'
  | 'Secondary Super Admin'
  | 'Admin'
  | 'Manager'
  | 'Employee';

export function getAccountTierLabel(
  user: Pick<UserRecord, 'role' | 'isMainAdmin'> | null | undefined,
): AccountTierLabel {
  if (!user) return 'Employee';
  if (isPrimarySuperAdmin(user)) return 'Primary Super Admin';
  if (isSecondarySuperAdmin(user)) return 'Secondary Super Admin';
  const canonical = toCanonicalRole(user.role);
  if (canonical === 'ADMIN') return 'Admin';
  if (canonical === 'MANAGER') return 'Manager';
  return 'Employee';
}

export function hasPermission(
  user: Pick<UserRecord, 'role' | 'permissions' | 'isMainAdmin' | 'status'>,
  permission: PermissionKey,
): boolean {
  if (user.status !== 'Active') return false;
  if (isSuperAdmin(user)) return true;
  return normalizePermissions(user.permissions, user.role).includes(permission);
}

export function hasAnyPermission(
  user: Pick<UserRecord, 'role' | 'permissions' | 'isMainAdmin' | 'status'>,
  permissions: readonly PermissionKey[],
): boolean {
  return permissions.some((p) => hasPermission(user, p));
}

export function hasAllPermissions(
  user: Pick<UserRecord, 'role' | 'permissions' | 'isMainAdmin' | 'status'>,
  permissions: readonly PermissionKey[],
): boolean {
  return permissions.every((p) => hasPermission(user, p));
}

/**
 * Ensures only the Primary Super Admin may grant or revoke owner-level master-catalog
 * permissions (doctors.manage, doctors.fees.manage, cabins.manage, eecp.manage_machines,
 * expenses.categories.manage).
 *
 * When `previousPermissions` is provided, checks only the delta (added or removed keys)
 * so Secondary Super Admins can manage operational permissions on an Admin without being
 * blocked by an owner-catalog permission already granted by the Primary Super Admin.
 */
export function assertPermissionAssignmentAllowed(
  actor: Pick<UserRecord, 'role' | 'isMainAdmin'>,
  permissions: readonly string[],
  previousPermissions?: readonly string[],
): void {
  if (isPrimarySuperAdmin(actor)) return;

  const nextSet = new Set(permissions);
  if (previousPermissions) {
    const prevSet = new Set(previousPermissions);
    for (const ownerPerm of SUPER_ADMIN_ONLY_PERMISSIONS) {
      if (nextSet.has(ownerPerm) !== prevSet.has(ownerPerm)) {
        throw new Error(
          `Forbidden: Only Primary Super Admin may grant or revoke owner master-catalog permission "${ownerPerm}".`,
        );
      }
    }
    return;
  }

  for (const p of permissions) {
    if (SUPER_ADMIN_ONLY_PERMISSIONS.has(p as PermissionKey)) {
      throw new Error(
        `Forbidden: Only Primary Super Admin may grant owner master-catalog permission "${p}".`,
      );
    }
  }
}

/**
 * Enforces strict multi-tier RBAC hierarchy & protection rules:
 *   PRIMARY SUPER ADMIN -> SECONDARY SUPER ADMIN -> ADMIN -> MANAGER -> EMPLOYEE
 *
 * - Primary Super Admin (isMainAdmin = true): never deleted, deactivated, demoted, stripped of
 *   ownership, or modified through ordinary user-management operations.
 * - Secondary Super Admin (role = SUPER_ADMIN, isMainAdmin = false):
 *   * Can only be managed (deactivate/reactivate/edit/reset password) by Primary Super Admin.
 *   * Cannot be hard-deleted (use deactivation).
 *   * Cannot be promoted to Primary or demoted to a lower role.
 *   * Cannot be deactivated if it is the last active SUPER_ADMIN.
 * - Self-modification: no user may modify their own role, account status, or permissions
 *   through administrative endpoints.
 * - Admin accounts: may only be managed by Super Admins (Primary or Secondary).
 * - Owner-catalog permissions: may only be granted or revoked by Primary Super Admin.
 */
export function assertUserModificationAllowed(params: {
  actor: Pick<UserRecord, 'id' | 'role' | 'isMainAdmin' | 'permissions'>;
  target: Pick<UserRecord, 'id' | 'role' | 'isMainAdmin' | 'status' | 'permissions'>;
  allUsers: Pick<UserRecord, 'id' | 'role' | 'isMainAdmin' | 'status'>[];
  nextRole?: string;
  nextStatus?: AccountStatus;
  nextPermissions?: readonly string[];
  isDelete?: boolean;
}): void {
  const { actor, target, allUsers, nextRole, nextStatus, nextPermissions, isDelete } = params;
  const actorIsPrimary = isPrimarySuperAdmin(actor);
  const actorIsSuperAdmin = isSuperAdmin(actor);
  const targetIsPrimary = isPrimarySuperAdmin(target);
  const targetIsSecondary = isSecondarySuperAdmin(target);
  const nextCanonicalRole = nextRole ? toCanonicalRole(nextRole) : undefined;
  const targetCanonicalRole = toCanonicalRole(target.role);

  // Prevent self-escalation, self-deactivation, or self-demotion via admin endpoints.
  if (actor.id === target.id) {
    if (isDelete) {
      throw new Error('Forbidden: You cannot deactivate or delete your own account.');
    }
    if (nextStatus && nextStatus !== target.status) {
      throw new Error('Forbidden: You cannot change your own account status.');
    }
    if (nextCanonicalRole && nextCanonicalRole !== targetCanonicalRole) {
      throw new Error('Forbidden: You cannot change your own role.');
    }
    if (nextPermissions !== undefined) {
      const prevSorted = normalizePermissions(target.permissions, target.role).join(',');
      const nextSorted = normalizePermissions(nextPermissions, target.role).join(',');
      if (prevSorted !== nextSorted) {
        throw new Error('Forbidden: You cannot modify your own permissions.');
      }
    }
  }

  // Primary Super Admin is permanently protected against all ordinary destructive/mutating ops.
  if (targetIsPrimary) {
    if (!actorIsPrimary) {
      throw new Error(
        'Forbidden: Only the Primary Super Admin (Clinic Owner) may manage the protected owner account. Modifications are blocked.',
      );
    }
    if (isDelete) {
      throw new Error('Forbidden: The Primary Super Admin account cannot be deleted.');
    }
    if (nextStatus && nextStatus !== 'Active') {
      throw new Error('Forbidden: The Primary Super Admin account cannot be deactivated or suspended.');
    }
    if (nextCanonicalRole && nextCanonicalRole !== 'SUPER_ADMIN') {
      throw new Error('Forbidden: The Primary Super Admin cannot be demoted or stripped of ownership.');
    }
    if (nextPermissions) {
      const normalized = normalizePermissions(nextPermissions, 'SUPER_ADMIN');
      if (normalized.length < ALL_PERMISSIONS.length) {
        throw new Error('Forbidden: Cannot remove permissions from the Primary Super Admin account.');
      }
    }
  }

  // Secondary Super Admin governance: Primary Super Admin only.
  if (targetIsSecondary) {
    if (!actorIsPrimary) {
      throw new Error(
        'Forbidden: Only the Primary Super Admin may manage Secondary Super Admin accounts.',
      );
    }
    if (isDelete) {
      throw new Error(
        'Forbidden: Secondary Super Admin accounts cannot be hard-deleted. Use deactivation instead.',
      );
    }
    if (nextCanonicalRole && nextCanonicalRole !== 'SUPER_ADMIN') {
      throw new Error(
        'Forbidden: Secondary Super Admin cannot be demoted. Deactivate the account instead.',
      );
    }
    if (nextStatus && nextStatus !== 'Active' && target.status === 'Active') {
      const otherActiveSuperAdmins = allUsers.filter(
        (u) => u.id !== target.id && isSuperAdmin(u) && u.status === 'Active',
      );
      if (otherActiveSuperAdmins.length === 0) {
        throw new Error('Forbidden: Cannot deactivate the last active Super Admin.');
      }
    }
    if (nextPermissions) {
      const normalized = normalizePermissions(nextPermissions, 'SUPER_ADMIN');
      if (normalized.length < ALL_PERMISSIONS.length) {
        throw new Error('Forbidden: Cannot remove operational permissions from a Super Admin account.');
      }
    }
  }

  // Block promoting non-SUPER_ADMIN accounts through ordinary PATCH; use Primary-only creation endpoint.
  if (nextCanonicalRole === 'SUPER_ADMIN' && !isSuperAdmin(target)) {
    throw new Error(
      'Forbidden: Super Admin accounts can only be created by the Primary Super Admin via the dedicated Super Admin management flow.',
    );
  }

  // Only Super Admins (Primary or Secondary) may manage Admin accounts.
  if ((targetCanonicalRole === 'ADMIN' || nextCanonicalRole === 'ADMIN') && !actorIsSuperAdmin) {
    throw new Error('Forbidden: Only a Super Admin may manage Admin accounts.');
  }

  if (nextPermissions) {
    assertPermissionAssignmentAllowed(actor, nextPermissions, target.permissions);
  }
}

/**
 * Administrative staff password reset permission matrix:
 * - PRIMARY SUPER ADMIN: can reset SECONDARY SUPER ADMIN, ADMIN, MANAGER, EMPLOYEE (never self or Primary)
 * - SECONDARY SUPER ADMIN: can reset ADMIN, MANAGER, EMPLOYEE (never self, Primary, or Secondary)
 * - ADMIN: can reset MANAGER, EMPLOYEE (never self, ADMIN, Primary, or Secondary)
 * - MANAGER / EMPLOYEE: cannot reset any passwords
 * - Inactive/Suspended actors cannot reset passwords
 */
export function canResetUserPassword(
  actor: Pick<UserRecord, 'id' | 'role' | 'isMainAdmin' | 'status'> | null | undefined,
  target: Pick<UserRecord, 'id' | 'role' | 'isMainAdmin'> | null | undefined,
): boolean {
  if (!actor || !target) return false;
  if (actor.status !== 'Active') return false;
  if (actor.id === target.id) return false;

  // Primary Super Admin password can NEVER be reset by anyone via ordinary endpoints.
  if (isPrimarySuperAdmin(target)) {
    return false;
  }

  const actorRole = toCanonicalRole(actor.role);
  const targetRole = toCanonicalRole(target.role);

  if (isPrimarySuperAdmin(actor)) {
    return (
      isSecondarySuperAdmin(target) ||
      targetRole === 'ADMIN' ||
      targetRole === 'MANAGER' ||
      targetRole === 'EMPLOYEE'
    );
  }

  if (isSecondarySuperAdmin(actor)) {
    return targetRole === 'ADMIN' || targetRole === 'MANAGER' || targetRole === 'EMPLOYEE';
  }

  if (actorRole === 'ADMIN') {
    return targetRole === 'MANAGER' || targetRole === 'EMPLOYEE';
  }

  return false;
}


