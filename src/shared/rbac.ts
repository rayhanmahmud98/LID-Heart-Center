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
 * Phase 2 granular PermissionKey arrays while strictly reserving owner-only keys for SUPER_ADMIN.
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
      const key = raw as PermissionKey;
      if (!SUPER_ADMIN_ONLY_PERMISSIONS.has(key)) {
        out.add(key);
      }
    }
  }

  // Legacy users with expenses.create also held edit access on non-approved vouchers.
  if (out.has('expenses.create')) {
    out.add('expenses.edit');
  }
  // Legacy users with reports.view retain reports.export.
  if (out.has('reports.view')) {
    out.add('reports.export');
  }

  return ALL_PERMISSIONS.filter((p) => out.has(p));
}

export function isSuperAdmin(
  user: Pick<UserRecord, 'role' | 'isMainAdmin'> | null | undefined,
): boolean {
  if (!user) return false;
  return Boolean(user.isMainAdmin || toCanonicalRole(user.role) === 'SUPER_ADMIN');
}

export function hasPermission(
  user: Pick<UserRecord, 'role' | 'permissions' | 'isMainAdmin' | 'status'>,
  permission: PermissionKey,
): boolean {
  if (user.status !== 'Active') return false;
  if (isSuperAdmin(user)) return true;
  if (SUPER_ADMIN_ONLY_PERMISSIONS.has(permission)) return false;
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

export function assertPermissionAssignmentAllowed(
  actor: Pick<UserRecord, 'role' | 'isMainAdmin'>,
  permissions: readonly string[],
): void {
  if (isSuperAdmin(actor)) return;
  for (const p of permissions) {
    if (SUPER_ADMIN_ONLY_PERMISSIONS.has(p as PermissionKey)) {
      throw new Error(
        `Forbidden: Only Super Admin may grant ownership master-catalog permission "${p}".`,
      );
    }
  }
}

/**
 * Enforces strict SUPER_ADMIN ownership-level protection rules:
 * - No other user/admin may delete, deactivate, suspend, demote, lock out, or strip permissions of SUPER_ADMIN.
 * - Cannot remove or demote the last active SUPER_ADMIN.
 * - Only SUPER_ADMIN can create/edit/deactivate/demote ADMIN accounts or transfer ownership.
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
  const actorIsSuperAdmin = isSuperAdmin(actor);
  const targetIsSuperAdmin = isSuperAdmin(target);
  const nextCanonicalRole = nextRole ? toCanonicalRole(nextRole) : undefined;
  const targetCanonicalRole = toCanonicalRole(target.role);

  if (targetIsSuperAdmin) {
    if (!actorIsSuperAdmin) {
      throw new Error(
        'Forbidden: Only the Super Admin (Clinic Owner) can modify the Super Admin account.',
      );
    }
    if (isDelete) {
      throw new Error('Forbidden: The Super Admin account cannot be deleted.');
    }
    if (nextStatus && nextStatus !== 'Active') {
      throw new Error('Forbidden: The Super Admin account cannot be deactivated or suspended.');
    }
    if (nextCanonicalRole && nextCanonicalRole !== 'SUPER_ADMIN') {
      const otherActiveSuperAdmins = allUsers.filter(
        (u) =>
          u.id !== target.id &&
          isSuperAdmin(u) &&
          u.status === 'Active',
      );
      if (otherActiveSuperAdmins.length === 0) {
        throw new Error('Forbidden: Cannot demote the last active Super Admin.');
      }
      throw new Error('Forbidden: Ownership transfer or Super Admin demotion is blocked.');
    }
    if (nextPermissions) {
      const normalized = normalizePermissions(nextPermissions, 'SUPER_ADMIN');
      if (normalized.length < ALL_PERMISSIONS.length) {
        throw new Error('Forbidden: Cannot remove permissions from the Super Admin account.');
      }
    }
  }

  if (nextCanonicalRole === 'SUPER_ADMIN' && !targetIsSuperAdmin) {
    throw new Error('Forbidden: Ownership transfer to another account is restricted.');
  }

  if ((targetCanonicalRole === 'ADMIN' || nextCanonicalRole === 'ADMIN') && !actorIsSuperAdmin) {
    throw new Error('Forbidden: Only the Super Admin may manage Admin accounts.');
  }

  if (nextPermissions) {
    assertPermissionAssignmentAllowed(actor, nextPermissions);
  }
}

/**
 * Administrative staff password reset permission matrix:
 * - SUPER_ADMIN: can reset ADMIN, MANAGER, EMPLOYEE (never self or another SUPER_ADMIN)
 * - ADMIN: can reset MANAGER, EMPLOYEE (never self, ADMIN, or SUPER_ADMIN)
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

  const actorRole = toCanonicalRole(actor.role);
  const targetRole = toCanonicalRole(target.role);

  if (target.isMainAdmin || targetRole === 'SUPER_ADMIN') {
    return false;
  }

  if (isSuperAdmin(actor) || actorRole === 'SUPER_ADMIN') {
    return targetRole === 'ADMIN' || targetRole === 'MANAGER' || targetRole === 'EMPLOYEE';
  }

  if (actorRole === 'ADMIN') {
    return targetRole === 'MANAGER' || targetRole === 'EMPLOYEE';
  }

  return false;
}

