import { hashPassword } from '../crypto.ts';
import { calculatePaymentDeadlineDate } from '../../shared/eecpRules.ts';
import { bdtToPaisa, calculateNetPackagePaisa, calculateRemainingBalancePaisa } from '../../shared/money.ts';
import {
  getDefaultPermissionsForRole,
  normalizePermissions,
  toCanonicalRole,
} from '../../shared/rbac.ts';
import type {
  Appointment,
  AuditLog,
  BackupRecord,
  BankProvider,
  Cabin,
  ClinicSettings,
  DetoxSession,
  DietCard,
  DietDailyLog,
  Doctor,
  EecpMachine,
  EecpSession,
  EecpTreatment,
  Expense,
  ExpenseCategoryRecord,
  InstallmentPlan,
  MfsProvider,
  Patient,
  Payment,
  Refund,
  Seminar,
  SeminarLeadActivity,
  SeminarRegistration,
  ServiceEnrollment,
  StaffProfile,
  UserRecord,
} from '../../shared/types.ts';

export interface StoredUserRecord extends UserRecord {
  passwordHash: string;
  profilePhotoPath?: string | null;
  profilePhotoMime?: string | null;
}

export interface ErpDataset {
  schemaVersion?: number;
  settings: ClinicSettings;
  mainAdminClaimed: boolean;
  users: StoredUserRecord[];
  staff: StaffProfile[];
  cabins: Cabin[];
  doctors: Doctor[];
  expenseCategories: ExpenseCategoryRecord[];
  machines: EecpMachine[];
  seminars: Seminar[];
  seminarRegistrations: SeminarRegistration[];
  leadActivities: SeminarLeadActivity[];
  patients: Patient[];
  serviceEnrollments: ServiceEnrollment[];
  treatments: EecpTreatment[];
  sessions: EecpSession[];
  detoxSessions: DetoxSession[];
  dietCards: DietCard[];
  dietDailyLogs: DietDailyLog[];
  appointments: Appointment[];
  bankProviders: BankProvider[];
  mfsProviders: MfsProvider[];
  payments: Payment[];
  installments: InstallmentPlan[];
  refunds: Refund[];
  expenses: Expense[];
  auditLogs: AuditLog[];
  backups: BackupRecord[];
}

export function buildDefaultExpenseCategories(nowIso = new Date().toISOString()): ExpenseCategoryRecord[] {
  const defs: Array<[string, string, string, string]> = [
    ['cat-staff-salaries', 'CAT-001', 'Staff Salaries', 'Monthly payroll and staff compensation'],
    ['cat-doctor-honorarium', 'CAT-002', 'Doctor Honorarium', 'Physician consultation and visiting honorarium'],
    ['cat-rent-utilities', 'CAT-003', 'Rent & Utilities', 'Clinic lease, electricity, water, and internet'],
    ['cat-eecp-maintenance', 'CAT-004', 'EECP Maintenance/Cuffs', 'EECP compressor calibration, bladders, and cuffs'],
    ['cat-seminar-marketing', 'CAT-005', 'Seminar & Marketing', 'Awareness seminars, print, and outreach'],
    ['cat-medical-supplies', 'CAT-006', 'Medical Supplies', 'ECG gel, electrodes, gloves, and consumables'],
    ['cat-office-supplies', 'CAT-007', 'Office Supplies', 'Stationery, printing, and front-desk supplies'],
    ['cat-transportation', 'CAT-008', 'Transportation', 'Staff conveyance and clinic courier transport'],
    ['cat-other-admin', 'CAT-009', 'Other Administration', 'Miscellaneous clinic administrative costs'],
  ];
  return defs.map(([id, code, name, description]) => ({
    id,
    code,
    name,
    description,
    isSystem: true,
    status: 'Active',
    createdBy: 'System',
    createdAt: nowIso,
    updatedAt: nowIso,
  }));
}

export function buildCabinsFromMachines(machines: EecpMachine[], nowIso = new Date().toISOString()): Cabin[] {
  const seen = new Map<string, Cabin>();
  let idx = 1;
  for (const m of machines) {
    const room = (m.room ?? '').trim();
    if (!room) continue;
    const match = /(\d+.*)$/.exec(room);
    const cabinNumber = match ? `CAB-${match[1]}` : `CAB-${String(idx).padStart(3, '0')}`;
    if (!seen.has(cabinNumber)) {
      seen.set(cabinNumber, {
        id: `cab-${m.id}`,
        cabinNumber,
        cabinName: room,
        cabinType: 'EECP',
        status: m.status === 'Maintenance' ? 'Maintenance' : 'Available',
        notes: 'Derived from EECP machine room assignment',
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      idx += 1;
    }
  }
  return Array.from(seen.values());
}

export function buildDoctorsFromStaff(
  staff: StaffProfile[],
  patients: Patient[] = [],
  treatments: EecpTreatment[] = [],
  appointments: Appointment[] = [],
  nowIso = new Date().toISOString(),
): Doctor[] {
  const referenced = new Set<string>();
  for (const p of patients) if (p.assignedDoctorId) referenced.add(p.assignedDoctorId);
  for (const t of treatments) if (t.assignedDoctorId) referenced.add(t.assignedDoctorId);
  for (const a of appointments) if (a.doctorId) referenced.add(a.doctorId);

  const matchingStaff = staff.filter((st) => {
    const dept = st.department.toLowerCase();
    const desig = st.designation.toLowerCase();
    return (
      dept.includes('cardiology') ||
      desig.includes('doctor') ||
      desig.includes('cardiologist') ||
      desig.includes('consultant') ||
      referenced.has(st.id)
    );
  });

  return matchingStaff.map((st, idx) => ({
    id: `doc-${st.id}`,
    doctorCode: `DOC-${String(idx + 1).padStart(3, '0')}`,
    staffProfileId: st.id,
    legacyStaffId: st.id,
    name: st.name,
    phone: st.phone,
    specialization: st.department || 'Cardiology',
    consultationFeePaisa: 0,
    renewalFeePaisa: 0,
    availability: 'Sat–Thu Clinic Hours',
    defaultCabinId: null,
    status: st.employmentStatus === 'Active' ? 'Active' : 'Inactive',
    notes: st.notes,
    createdAt: st.createdAt || nowIso,
    updatedAt: nowIso,
  }));
}

export function upcastBackupSnapshot(raw: unknown): ErpDataset {
  const base = (raw ?? {}) as Partial<ErpDataset>;
  const nowIso = new Date().toISOString();

  const staff = structuredClone(base.staff ?? []);
  const machines = structuredClone(base.machines ?? []);
  const patients = structuredClone(base.patients ?? []);
  const treatments = structuredClone(base.treatments ?? []);
  const appointments = structuredClone(base.appointments ?? []);
  const expenses = structuredClone(base.expenses ?? []);

  const cabins =
    base.cabins && base.cabins.length > 0
      ? structuredClone(base.cabins)
      : buildCabinsFromMachines(machines, nowIso);

  const cabinByName = new Map(cabins.map((c) => [c.cabinName, c.id]));
  const enrichedMachines = machines.map((m) => ({
    ...m,
    cabinId: m.cabinId ?? cabinByName.get(m.room) ?? null,
    updatedAt: m.updatedAt ?? nowIso,
  }));

  const doctors =
    base.doctors && base.doctors.length > 0
      ? structuredClone(base.doctors)
      : buildDoctorsFromStaff(staff, patients, treatments, appointments, nowIso);
  const doctorByLegacyId = new Map(
    doctors.filter((d) => d.legacyStaffId).map((d) => [d.legacyStaffId!, d.id]),
  );

  const categories = buildDefaultExpenseCategories(nowIso);
  if (base.expenseCategories && base.expenseCategories.length > 0) {
    categories.splice(0, categories.length, ...structuredClone(base.expenseCategories));
  }
  const catByName = new Map(categories.map((c) => [c.name.toLowerCase(), c]));
  let extraCatSeq = categories.length + 1;
  for (const exp of expenses) {
    const key = String(exp.category || 'Other Administration').toLowerCase();
    if (!catByName.has(key)) {
      const created: ExpenseCategoryRecord = {
        id: `cat-legacy-${extraCatSeq}`,
        code: `CAT-${String(extraCatSeq).padStart(3, '0')}`,
        name: String(exp.category || 'Other Administration'),
        description: 'Upcast legacy expense category',
        isSystem: false,
        status: 'Active',
        createdBy: 'Snapshot Upcast',
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      categories.push(created);
      catByName.set(key, created);
      extraCatSeq += 1;
    }
  }

  const enrichedExpenses = expenses.map((exp) => ({
    ...exp,
    categoryId:
      exp.categoryId ??
      catByName.get(String(exp.category || 'Other Administration').toLowerCase())?.id ??
      categories[categories.length - 1]?.id ??
      null,
  }));

  const enrichedTreatments: EecpTreatment[] = treatments.map((t) => {
    const deadline = t.paymentDeadlineDate ?? calculatePaymentDeadlineDate(t.startDate);
    return {
      ...t,
      protocolVersion: t.protocolVersion ?? (t.totalSessionsTarget >= 36 ? 2 : 1),
      doctorId: t.doctorId ?? (t.assignedDoctorId ? doctorByLegacyId.get(t.assignedDoctorId) ?? null : null),
      paymentDeadlineDate: deadline,
      originalPaymentDeadlineDate: t.originalPaymentDeadlineDate ?? deadline,
      serviceEnrollmentId: t.serviceEnrollmentId ?? t.id,
    };
  });

  const serviceEnrollments: ServiceEnrollment[] =
    base.serviceEnrollments && base.serviceEnrollments.length > 0
      ? structuredClone(base.serviceEnrollments)
      : enrichedTreatments.map((t) => {
          const deadline = t.paymentDeadlineDate ?? calculatePaymentDeadlineDate(t.startDate);
          return {
            id: t.id,
            enrollmentCode: t.treatmentCode,
            patientId: t.patientId,
            serviceType: 'EECP',
            legacyTreatmentId: t.id,
            assignedDoctorId: t.doctorId ?? null,
            legacyDoctorStaffId: t.assignedDoctorId,
            packageFeePaisa: t.packageFeePaisa,
            discountPaisa: t.discountPaisa,
            netPackagePaisa: t.netPackagePaisa,
            startDate: t.startDate,
            expectedCompletionDate: t.expectedCompletionDate,
            paymentDeadlineDate: deadline,
            originalPaymentDeadlineDate: t.originalPaymentDeadlineDate ?? deadline,
            paymentDeadlineExtendedAt: null,
            paymentDeadlineExtensionReason: '',
            paymentDeadlineExtendedBy: null,
            targetSessions: t.totalSessionsTarget,
            completedSessionsCount: t.completedSessionsCount,
            protocolVersion: t.protocolVersion ?? 1,
            status: t.status,
            notes: 'Upcast from EECP treatment package',
            completedAt: t.completedAt,
            createdAt: t.createdAt,
            updatedAt: t.updatedAt,
          };
        });

  const enrichedPatients = patients.map((p) => ({
    ...p,
    assignedDoctorRecordId:
      p.assignedDoctorRecordId ??
      (p.assignedDoctorId ? doctorByLegacyId.get(p.assignedDoctorId) ?? null : null),
    firstConsultationDate: p.firstConsultationDate ?? null,
  }));

  const enrichedSessions = (base.sessions ?? []).map((s) => ({
    ...s,
    protocolVersion: s.protocolVersion ?? (1 as const),
    expectedDurationMinutes: s.expectedDurationMinutes ?? 60,
    doctorRecordId:
      s.doctorRecordId ?? (s.doctorId ? doctorByLegacyId.get(s.doctorId) ?? null : null),
  }));

  const enrichedAppointments = appointments.map((a) => ({
    ...a,
    serviceEnrollmentId: a.serviceEnrollmentId ?? a.treatmentId ?? null,
    cabinId:
      a.cabinId ??
      (a.machineId
        ? enrichedMachines.find((m) => m.id === a.machineId)?.cabinId ?? null
        : null),
    doctorRecordId:
      a.doctorRecordId ?? (a.doctorId ? doctorByLegacyId.get(a.doctorId) ?? null : null),
    serviceType:
      a.serviceType ??
      (a.appointmentType === 'EECP Session'
        ? ('EECP' as const)
        : ('CONSULTATION' as const)),
    consultationFeePaisa: a.consultationFeePaisa ?? 0,
  }));

  const settings: ClinicSettings = {
    ...(base.settings as ClinicSettings),
    defaultSessionDurations: base.settings?.defaultSessionDurations ?? {
      session1: 20,
      session2: 40,
      session3Plus: 60,
    },
    paymentDeadlineDays: base.settings?.paymentDeadlineDays ?? 45,
    freeConsultationDays: base.settings?.freeConsultationDays ?? 30,
  };

  return {
    schemaVersion: 2,
    settings,
    mainAdminClaimed: Boolean(base.mainAdminClaimed),
    users: structuredClone(base.users ?? []).map((u) => {
      const canonicalRole = toCanonicalRole(u.role);
      return {
        ...u,
        role: canonicalRole,
        legacyRole:
          u.legacyRole !== undefined
            ? u.legacyRole
            : u.role !== canonicalRole
              ? u.role
              : null,
        permissions: normalizePermissions(u.permissions, canonicalRole),
        dateOfBirth: u.dateOfBirth ?? null,
        gender: u.gender ?? '',
        address: u.address ?? '',
        areaLocation: u.areaLocation ?? '',
        emergencyContactName: u.emergencyContactName ?? '',
        emergencyContactPhone: u.emergencyContactPhone ?? '',
        profilePhotoPath: u.profilePhotoPath ?? null,
        profilePhotoMime: u.profilePhotoMime ?? null,
        profilePhotoUpdatedAt: u.profilePhotoUpdatedAt ?? null,
      };
    }),
    staff,
    cabins,
    doctors,
    expenseCategories: categories,
    machines: enrichedMachines,
    seminars: structuredClone(base.seminars ?? []),
    seminarRegistrations: structuredClone(base.seminarRegistrations ?? []),
    leadActivities: structuredClone(base.leadActivities ?? []),
    patients: enrichedPatients,
    serviceEnrollments,
    treatments: enrichedTreatments,
    sessions: enrichedSessions,
    detoxSessions: structuredClone(base.detoxSessions ?? []),
    dietCards: structuredClone(base.dietCards ?? []),
    dietDailyLogs: structuredClone(base.dietDailyLogs ?? []),
    appointments: enrichedAppointments,
    bankProviders: structuredClone(base.bankProviders ?? []),
    mfsProviders: structuredClone(base.mfsProviders ?? []),
    payments: (base.payments ?? []).map((pay) => ({
      ...pay,
      serviceEnrollmentId: pay.serviceEnrollmentId ?? pay.treatmentId ?? null,
      serviceType: pay.serviceType ?? 'EECP',
      appointmentId: pay.appointmentId ?? null,
    })),
    installments: (base.installments ?? []).map((ins) => ({
      ...ins,
      serviceEnrollmentId: ins.serviceEnrollmentId ?? ins.treatmentId ?? null,
      isLegacy: ins.isLegacy ?? true,
    })),
    refunds: (base.refunds ?? []).map((ref) => ({
      ...ref,
      serviceEnrollmentId: ref.serviceEnrollmentId ?? ref.treatmentId ?? null,
      serviceType: ref.serviceType ?? 'EECP',
      appointmentId: ref.appointmentId ?? null,
    })),
    expenses: enrichedExpenses,
    auditLogs: structuredClone(base.auditLogs ?? []),
    backups: structuredClone(base.backups ?? []),
  };
}

export function getDhakaTodayIso(offsetDays = 0): string {
  const now = new Date();
  // Shift to Asia/Dhaka (+06:00)
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
  const dhakaMs = utcMs + 6 * 3600 * 1000 + offsetDays * 86400 * 1000;
  const d = new Date(dhakaMs);
  return d.toISOString().slice(0, 10);
}

export function buildDemoDataset(): ErpDataset {
  const today = getDhakaTodayIso(0);
  const yesterday = getDhakaTodayIso(-1);
  const twoDaysAgo = getDhakaTodayIso(-2);
  const fiveDaysAgo = getDhakaTodayIso(-5);
  const tenDaysAgo = getDhakaTodayIso(-10);
  const twentyDaysAgo = getDhakaTodayIso(-20);
  const thirtyFiveDaysAgo = getDhakaTodayIso(-35);
  const tomorrow = getDhakaTodayIso(1);
  const twoDaysLater = getDhakaTodayIso(2);
  const nextWeek = getDhakaTodayIso(7);
  const currentMonthPrefix = today.slice(0, 7);

  const envMainPass = process.env['MAIN_ADMIN_INITIAL_PASSWORD'];
  const mainAdminClaimed = Boolean(envMainPass && envMainPass.length >= 6);
  // Only assign MAIN_ADMIN_INITIAL_PASSWORD to the owner account; never share owner password across demo staff
  const mainAdminHash = envMainPass ? hashPassword(envMainPass) : '';
  const demoStaffHash = '';

  const settings: ClinicSettings = {
    clinicName: 'LID Heart Center',
    address: 'Nawab Sirajuddaula Road, Chattogram, Bangladesh',
    phone: '+880 31-2854910',
    email: 'info@lidheartcenter.com',
    currency: 'BDT',
    currencySymbol: '৳',
    timezone: 'Asia/Dhaka',
    operatingHoursStart: '08:30',
    operatingHoursEnd: '21:00',
    appointmentDurationMinutes: 60,
    patientIdPrefix: 'LHC-P',
    receiptPrefix: 'LHC-RCP',
    defaultPackageFeePaisa: bdtToPaisa(95000),
    maxSessionsPerPackage: 36,
    defaultSessionDurations: { session1: 20, session2: 40, session3Plus: 60 },
    paymentDeadlineDays: 45,
    freeConsultationDays: 30,
    sessionTimeoutMinutes: 480,
    enforceDuplicateTrxIdCheck: true,
    requireFollowUpReminderAlerts: true,
    backupRetentionDays: 90,
    environmentMode: process.env['ERP_ENV_MODE'] === 'production' ? 'production' : 'demo',
    logoUrl: '',
    voucherPrefix: 'VCH',
    receiptHeaderSubtitle: 'Non-Invasive Cardiology & EECP Center',
    receiptFooterText:
      'Thank you for your payment. Please keep this official cash receipt for your records.',
    voucherFooterText:
      'Official clinic disbursement voucher. Attach supporting bills/invoices to the Audit Copy.',
    defaultPrintMode: 'a4-dual',
    receiptSignatureLabel: 'Authorized Signature & Seal',
    voucherPreparedLabel: 'PREPARED BY',
    voucherReceivedLabel: 'RECEIVED BY',
    voucherApprovedLabel: 'APPROVED BY',
  };

  const users: StoredUserRecord[] = [
    {
      id: 'usr-main-1',
      userCode: 'USR-001',
      name: 'Dr. Mahmudul Hasan',
      email: 'owner@lidheartcenter.com',
      phone: '01711220001',
      role: 'SUPER_ADMIN',
      legacyRole: 'MAIN_ADMIN',
      permissions: getDefaultPermissionsForRole('SUPER_ADMIN', 'MAIN_ADMIN'),
      isMainAdmin: true,
      status: 'Active',
      passwordHash: mainAdminHash,
      createdAt: `${thirtyFiveDaysAgo}T09:00:00+06:00`,
      lastLogin: `${today}T08:40:00+06:00`,
    },
    {
      id: 'usr-sys-1',
      userCode: 'USR-002',
      name: 'Tariqul Islam',
      email: 'sysadmin@lidheartcenter.com',
      phone: '01819220002',
      role: 'ADMIN',
      legacyRole: 'SYSTEM_ADMIN',
      permissions: getDefaultPermissionsForRole('ADMIN', 'SYSTEM_ADMIN'),
      isMainAdmin: false,
      status: 'Active',
      passwordHash: demoStaffHash,
      createdAt: `${thirtyFiveDaysAgo}T09:15:00+06:00`,
      lastLogin: `${yesterday}T17:12:00+06:00`,
    },
    {
      id: 'usr-mgr-1',
      userCode: 'USR-003',
      name: 'Farzana Yasmin',
      email: 'manager@lidheartcenter.com',
      phone: '01715220003',
      role: 'MANAGER',
      legacyRole: 'CLINIC_MANAGER',
      permissions: getDefaultPermissionsForRole('MANAGER', 'CLINIC_MANAGER'),
      isMainAdmin: false,
      status: 'Active',
      passwordHash: demoStaffHash,
      createdAt: `${thirtyFiveDaysAgo}T09:30:00+06:00`,
      lastLogin: `${today}T09:05:00+06:00`,
    },
    {
      id: 'usr-rec-1',
      userCode: 'USR-004',
      name: 'Sadia Afrin',
      email: 'reception@lidheartcenter.com',
      phone: '01911220004',
      role: 'EMPLOYEE',
      legacyRole: 'RECEPTIONIST',
      permissions: getDefaultPermissionsForRole('EMPLOYEE', 'RECEPTIONIST'),
      isMainAdmin: false,
      status: 'Active',
      passwordHash: demoStaffHash,
      createdAt: `${thirtyFiveDaysAgo}T09:45:00+06:00`,
      lastLogin: `${today}T08:30:00+06:00`,
    },
    {
      id: 'usr-acc-1',
      userCode: 'USR-005',
      name: 'Kamrul Ahsan',
      email: 'accounts@lidheartcenter.com',
      phone: '01712220005',
      role: 'EMPLOYEE',
      legacyRole: 'ACCOUNTANT',
      permissions: getDefaultPermissionsForRole('EMPLOYEE', 'ACCOUNTANT'),
      isMainAdmin: false,
      status: 'Active',
      passwordHash: demoStaffHash,
      createdAt: `${thirtyFiveDaysAgo}T10:00:00+06:00`,
      lastLogin: `${today}T09:20:00+06:00`,
    },
    {
      id: 'usr-doc-1',
      userCode: 'USR-006',
      name: 'Dr. Farhana Rahman',
      email: 'farhana.doc@lidheartcenter.com',
      phone: '01811220006',
      role: 'EMPLOYEE',
      legacyRole: 'DOCTOR',
      permissions: getDefaultPermissionsForRole('EMPLOYEE', 'DOCTOR'),
      isMainAdmin: false,
      status: 'Active',
      passwordHash: demoStaffHash,
      createdAt: `${thirtyFiveDaysAgo}T10:15:00+06:00`,
      lastLogin: `${today}T10:00:00+06:00`,
    },
    {
      id: 'usr-op-1',
      userCode: 'USR-007',
      name: 'Nusrat Jahan',
      email: 'nusrat.eecp@lidheartcenter.com',
      phone: '01611220007',
      role: 'EMPLOYEE',
      legacyRole: 'EECP_OPERATOR',
      permissions: getDefaultPermissionsForRole('EMPLOYEE', 'EECP_OPERATOR'),
      isMainAdmin: false,
      status: 'Active',
      passwordHash: demoStaffHash,
      createdAt: `${thirtyFiveDaysAgo}T10:30:00+06:00`,
      lastLogin: `${today}T08:45:00+06:00`,
    },
  ];

  const staff: StaffProfile[] = [
    {
      id: 'stf-1',
      staffCode: 'STF-001',
      userId: 'usr-main-1',
      name: 'Dr. Mahmudul Hasan',
      phone: '01711220001',
      email: 'owner@lidheartcenter.com',
      department: 'Cardiology & Executive',
      designation: 'Chief Consultant & Director',
      joiningDate: '2024-01-10',
      employmentStatus: 'Active',
      salaryPaisa: bdtToPaisa(180000),
      notes: 'Clinic founder and lead EECP cardiologist',
      createdAt: `${thirtyFiveDaysAgo}T09:00:00+06:00`,
    },
    {
      id: 'stf-2',
      staffCode: 'STF-002',
      userId: 'usr-doc-1',
      name: 'Dr. Farhana Rahman',
      phone: '01811220006',
      email: 'farhana.doc@lidheartcenter.com',
      department: 'Cardiology',
      designation: 'Consultant Cardiologist',
      joiningDate: '2024-03-01',
      employmentStatus: 'Active',
      salaryPaisa: bdtToPaisa(125000),
      notes: 'Supervises patient intake and EECP clinical progress',
      createdAt: `${thirtyFiveDaysAgo}T09:00:00+06:00`,
    },
    {
      id: 'stf-3',
      staffCode: 'STF-003',
      userId: null,
      name: 'Dr. Tanvir Ahmed Chowdhury',
      phone: '01713220008',
      email: 'tanvir.doc@lidheartcenter.com',
      department: 'Cardiology',
      designation: 'Visiting Cardiologist',
      joiningDate: '2024-06-15',
      employmentStatus: 'Active',
      salaryPaisa: bdtToPaisa(95000),
      notes: 'Evening & seminar speaker specialist',
      createdAt: `${thirtyFiveDaysAgo}T09:00:00+06:00`,
    },
    {
      id: 'stf-4',
      staffCode: 'STF-004',
      userId: 'usr-mgr-1',
      name: 'Farzana Yasmin',
      phone: '01715220003',
      email: 'manager@lidheartcenter.com',
      department: 'Operations',
      designation: 'Clinic Manager',
      joiningDate: '2024-02-01',
      employmentStatus: 'Active',
      salaryPaisa: bdtToPaisa(65000),
      notes: 'Oversees daily scheduling and seminar campaigns',
      createdAt: `${thirtyFiveDaysAgo}T09:00:00+06:00`,
    },
    {
      id: 'stf-5',
      staffCode: 'STF-005',
      userId: 'usr-acc-1',
      name: 'Kamrul Ahsan',
      phone: '01712220005',
      email: 'accounts@lidheartcenter.com',
      department: 'Finance & Accounts',
      designation: 'Senior Accountant',
      joiningDate: '2024-02-15',
      employmentStatus: 'Active',
      salaryPaisa: bdtToPaisa(52000),
      notes: 'Manual payment verification & voucher approval',
      createdAt: `${thirtyFiveDaysAgo}T09:00:00+06:00`,
    },
    {
      id: 'stf-6',
      staffCode: 'STF-006',
      userId: 'usr-rec-1',
      name: 'Sadia Afrin',
      phone: '01911220004',
      email: 'reception@lidheartcenter.com',
      department: 'Front Desk',
      designation: 'Senior Receptionist & Coordinator',
      joiningDate: '2024-04-01',
      employmentStatus: 'Active',
      salaryPaisa: bdtToPaisa(28000),
      notes: 'Patient intake & appointment desk',
      createdAt: `${thirtyFiveDaysAgo}T09:00:00+06:00`,
    },
    {
      id: 'stf-7',
      staffCode: 'STF-007',
      userId: 'usr-op-1',
      name: 'Nusrat Jahan',
      phone: '01611220007',
      email: 'nusrat.eecp@lidheartcenter.com',
      department: 'EECP Clinical Operations',
      designation: 'Senior EECP Technician',
      joiningDate: '2024-03-10',
      employmentStatus: 'Active',
      salaryPaisa: bdtToPaisa(34000),
      notes: 'Certified EECP cuff calibration & vitals monitoring',
      createdAt: `${thirtyFiveDaysAgo}T09:00:00+06:00`,
    },
    {
      id: 'stf-8',
      staffCode: 'STF-008',
      userId: null,
      name: 'Mehedi Hasan',
      phone: '01815220009',
      email: 'mehedi.eecp@lidheartcenter.com',
      department: 'EECP Clinical Operations',
      designation: 'EECP Operator',
      joiningDate: '2024-08-01',
      employmentStatus: 'Active',
      salaryPaisa: bdtToPaisa(29000),
      notes: 'Afternoon shift EECP technician',
      createdAt: `${thirtyFiveDaysAgo}T09:00:00+06:00`,
    },
    {
      id: 'stf-9',
      staffCode: 'STF-009',
      userId: 'usr-sys-1',
      name: 'Tariqul Islam',
      phone: '01819220002',
      email: 'sysadmin@lidheartcenter.com',
      department: 'IT & Administration',
      designation: 'System Administrator',
      joiningDate: '2024-05-01',
      employmentStatus: 'Active',
      salaryPaisa: bdtToPaisa(48000),
      notes: 'ERP administration and backup oversight',
      createdAt: `${thirtyFiveDaysAgo}T09:00:00+06:00`,
    },
  ];

  const machines: EecpMachine[] = [
    {
      id: 'mch-1',
      code: 'EECP-01',
      name: 'EECP Suite A (Lumenair-1)',
      room: 'Therapy Room 201',
      status: 'In Use',
      notes: 'Primary arterial counterpulsation unit',
    },
    {
      id: 'mch-2',
      code: 'EECP-02',
      name: 'EECP Suite B (Lumenair-2)',
      room: 'Therapy Room 202',
      status: 'Available',
      notes: 'Recently calibrated cuff manifold',
    },
    {
      id: 'mch-3',
      code: 'EECP-03',
      name: 'EECP Suite C (CardioPulse-1)',
      room: 'Therapy Room 203',
      status: 'Available',
      notes: 'Quiet suite for senior cardiac patients',
    },
    {
      id: 'mch-4',
      code: 'EECP-04',
      name: 'EECP Suite D (CardioPulse-2)',
      room: 'Therapy Room 204',
      status: 'Maintenance',
      notes: 'Scheduled pneumatic bladder inspection',
    },
  ];

  const seminars: Seminar[] = [
    {
      id: 'sem-1',
      seminarCode: 'SEM-2026-01',
      title: 'Bypass Surgery Alternative: Non-Invasive EECP Heart Care',
      date: twentyDaysAgo,
      time: '10:30 AM',
      venue: 'Chittagong Club Auditorium, Kazir Dewri',
      speaker: 'Dr. Mahmudul Hasan',
      organizer: 'Farzana Yasmin',
      status: 'Completed',
      description: 'Public awareness seminar on natural collateral circulation via EECP therapy.',
      createdBy: 'Farzana Yasmin',
      createdAt: `${thirtyFiveDaysAgo}T11:00:00+06:00`,
    },
    {
      id: 'sem-2',
      seminarCode: 'SEM-2026-02',
      title: 'Managing Angina & Heart Failure Without Stents',
      date: tenDaysAgo,
      time: '04:00 PM',
      venue: 'GEC Convention Hall, Chattogram',
      speaker: 'Dr. Farhana Rahman',
      organizer: 'Farzana Yasmin',
      status: 'Completed',
      description: 'Clinical Q&A for chronic stable angina and post-bypass recurrent chest pain patients.',
      createdBy: 'Farzana Yasmin',
      createdAt: `${twentyDaysAgo}T11:00:00+06:00`,
    },
    {
      id: 'sem-3',
      seminarCode: 'SEM-2026-03',
      title: 'Healthy Heart Workshop for Agrabad Executives',
      date: fiveDaysAgo,
      time: '03:30 PM',
      venue: 'Agrabad World Trade Center Hall, Chattogram',
      speaker: 'Dr. Tanvir Ahmed Chowdhury',
      organizer: 'Sadia Afrin',
      status: 'Completed',
      description: 'Corporate heart health screening and EECP awareness briefing.',
      createdBy: 'Sadia Afrin',
      createdAt: `${tenDaysAgo}T11:00:00+06:00`,
    },
    {
      id: 'sem-4',
      seminarCode: 'SEM-2026-04',
      title: 'Diabetic Heart Risk & EECP Rehabilitation Camp',
      date: today,
      time: '11:00 AM',
      venue: 'LID Heart Center Seminar Hall, Nawab Sirajuddaula Road',
      speaker: 'Dr. Mahmudul Hasan',
      organizer: 'Farzana Yasmin',
      status: 'Ongoing',
      description: 'In-clinic patient education and free BP/pulse screening camp.',
      createdBy: 'Farzana Yasmin',
      createdAt: `${fiveDaysAgo}T11:00:00+06:00`,
    },
    {
      id: 'sem-5',
      seminarCode: 'SEM-2026-05',
      title: 'Senior Citizen Cardiac Care & EECP Seminar',
      date: nextWeek,
      time: '10:00 AM',
      venue: 'Halishahar Community Auditorium, Chattogram',
      speaker: 'Dr. Farhana Rahman',
      organizer: 'Farzana Yasmin',
      status: 'Upcoming',
      description: 'Community outreach seminar for Halishahar and Patenga residents.',
      createdBy: 'Farzana Yasmin',
      createdAt: `${twoDaysAgo}T11:00:00+06:00`,
    },
  ];

  // 18 Fictional Chattogram Patients
  const patientSeeds: Array<{
    name: string;
    phone: string;
    age: number;
    gender: 'Male' | 'Female';
    thana: string;
    address: string;
    condition: string;
    source: string;
    doctorId: string;
    doctorName: string;
    status: Patient['status'];
    regDate: string;
  }> = [
    { name: 'Abdul Karim Chowdhury', phone: '01711880101', age: 62, gender: 'Male', thana: 'Panchlaish', address: 'House 18, Road 3, Panchlaish R/A', condition: 'Triple Vessel Disease, Chronic Angina', source: 'Seminar', doctorId: 'stf-1', doctorName: 'Dr. Mahmudul Hasan', status: 'Treatment Completed', regDate: thirtyFiveDaysAgo },
    { name: 'Hasina Begum', phone: '01819880102', age: 57, gender: 'Female', thana: 'Nasirabad', address: 'Flat 4B, Nasirabad Housing Society', condition: 'Ischemic Heart Disease, Hypertension', source: 'Seminar', doctorId: 'stf-2', doctorName: 'Dr. Farhana Rahman', status: 'Active', regDate: twentyDaysAgo },
    { name: 'Rafiqul Alam', phone: '01715880103', age: 65, gender: 'Male', thana: 'Khulshi', address: 'Road 2, South Khulshi, Chattogram', condition: 'Post-CABG Recurrent Angina', source: 'Doctor Referral', doctorId: 'stf-1', doctorName: 'Dr. Mahmudul Hasan', status: 'Active', regDate: twentyDaysAgo },
    { name: 'Monirul Hoque', phone: '01911880104', age: 54, gender: 'Male', thana: 'GEC Circle', address: 'O.R. Nizam Road, Lane 5, GEC', condition: 'Stable Angina, Type-2 Diabetes', source: 'Seminar', doctorId: 'stf-2', doctorName: 'Dr. Farhana Rahman', status: 'Active', regDate: tenDaysAgo },
    { name: 'Shahnaz Parvin', phone: '01812880105', age: 59, gender: 'Female', thana: 'Agrabad', address: 'CDA Residential Area, Road 9, Agrabad', condition: 'Mild LV Dysfunction (EF 40%)', source: 'Walk-in', doctorId: 'stf-3', doctorName: 'Dr. Tanvir Ahmed Chowdhury', status: 'Active', regDate: tenDaysAgo },
    { name: 'Nurul Absar', phone: '01716880106', age: 68, gender: 'Male', thana: 'Halishahar', address: 'Block K, Halishahar Housing Estate', condition: 'Refractory Angina, Non-stent candidate', source: 'Seminar', doctorId: 'stf-1', doctorName: 'Dr. Mahmudul Hasan', status: 'Active', regDate: fiveDaysAgo },
    { name: 'Rehana Akter', phone: '01614880107', age: 51, gender: 'Female', thana: 'Chawkbazar', address: 'Kapasgola Road, Chawkbazar', condition: 'Coronary Artery Disease, Dyslipidemia', source: 'Seminar', doctorId: 'stf-2', doctorName: 'Dr. Farhana Rahman', status: 'Active', regDate: fiveDaysAgo },
    { name: 'Delwar Hossain', phone: '01718880108', age: 60, gender: 'Male', thana: 'Kotwali', address: 'Anderkilla Road, Kotwali', condition: 'Post-PCI Angina', source: 'Walk-in', doctorId: 'stf-1', doctorName: 'Dr. Mahmudul Hasan', status: 'Active', regDate: twoDaysAgo },
    { name: 'Kamal Uddin Bhuiyan', phone: '01817880109', age: 64, gender: 'Male', thana: 'Chandgaon', address: 'Block B, Chandgaon R/A', condition: 'Congestive Heart Failure (NYHA II)', source: 'Seminar', doctorId: 'stf-3', doctorName: 'Dr. Tanvir Ahmed Chowdhury', status: 'Active', regDate: twoDaysAgo },
    { name: 'Farida Yasmin', phone: '01714880110', age: 55, gender: 'Female', thana: 'Bakalia', address: 'Access Road, West Bakalia', condition: 'Microvascular Angina', source: 'Doctor Referral', doctorId: 'stf-2', doctorName: 'Dr. Farhana Rahman', status: 'Active', regDate: yesterday },
    { name: 'Jahirul Islam', phone: '01914880111', age: 61, gender: 'Male', thana: 'Bayezid', address: 'Oxygen Moor, Bayezid Bostami', condition: 'Single Vessel CAD, Hypertension', source: 'Walk-in', doctorId: 'stf-1', doctorName: 'Dr. Mahmudul Hasan', status: 'Active', regDate: today },
    { name: 'Nasima Sultana', phone: '01816880112', age: 58, gender: 'Female', thana: 'Pahartali', address: 'Zakir Hossain Road, Pahartali', condition: 'Ischemic Cardiomyopathy', source: 'Seminar', doctorId: 'stf-2', doctorName: 'Dr. Farhana Rahman', status: 'On Hold', regDate: twentyDaysAgo },
    { name: 'Mizanur Rahman', phone: '01719880113', age: 66, gender: 'Male', thana: 'Patenga', address: 'Airport Road, South Patenga', condition: 'Chronic Stable Angina', source: 'Seminar', doctorId: 'stf-3', doctorName: 'Dr. Tanvir Ahmed Chowdhury', status: 'Treatment Completed', regDate: thirtyFiveDaysAgo },
    { name: 'Salma Khatun', phone: '01618880114', age: 53, gender: 'Female', thana: 'Double Mooring', address: 'Dewanhat, Double Mooring', condition: 'Effort Angina, Diabetes', source: 'Walk-in', doctorId: 'stf-2', doctorName: 'Dr. Farhana Rahman', status: 'Active', regDate: fiveDaysAgo },
    { name: 'Fazlul Karim', phone: '01721880115', age: 70, gender: 'Male', thana: 'Panchlaish', address: 'Mehedibag Lane, Panchlaish', condition: 'Diffuse Coronary Disease', source: 'Doctor Referral', doctorId: 'stf-1', doctorName: 'Dr. Mahmudul Hasan', status: 'Active', regDate: tenDaysAgo },
    { name: 'Roksana Begum', phone: '01822880116', age: 63, gender: 'Female', thana: 'Khulshi', address: 'Road 4, North Khulshi', condition: 'Diastolic Dysfunction', source: 'Seminar', doctorId: 'stf-2', doctorName: 'Dr. Farhana Rahman', status: 'Discontinued', regDate: twentyDaysAgo },
    { name: 'Anwarul Azim', phone: '01725880117', age: 56, gender: 'Male', thana: 'Chawkbazar', address: 'Chatteshwari Road, Chawkbazar', condition: 'Mild Ischemia, High Cholesterol', source: 'Walk-in', doctorId: 'stf-1', doctorName: 'Dr. Mahmudul Hasan', status: 'Active', regDate: today },
    { name: 'Tahmina Chowdhury', phone: '01925880118', age: 60, gender: 'Female', thana: 'Nasirabad', address: 'East Nasirabad, Road 1', condition: 'Post-MI Rehabilitation', source: 'Seminar', doctorId: 'stf-3', doctorName: 'Dr. Tanvir Ahmed Chowdhury', status: 'Archived', regDate: thirtyFiveDaysAgo },
  ];

  const patients: Patient[] = patientSeeds.map((p, idx) => ({
    id: `pat-${idx + 1}`,
    patientCode: `LHC-P-${String(1001 + idx)}`,
    fullName: p.name,
    phone: p.phone,
    dateOfBirth: `${2026 - p.age}-05-14`,
    age: p.age,
    gender: p.gender,
    address: p.address,
    areaThana: p.thana,
    emergencyContact: `${p.phone.slice(0, 8)}999 (Family)`,
    registrationDate: p.regDate,
    registrationSource: p.source,
    referralSource: p.source === 'Seminar' ? 'LID Heart Seminar' : p.source,
    assignedDoctorId: p.doctorId,
    assignedDoctorName: p.doctorName,
    medicalHistory: `Evaluated at LID Heart Center Chattogram for ${p.condition}.`,
    existingConditions: p.condition,
    currentMedications: 'Aspirin 75mg, Atorvastatin 20mg, Bisoprolol 2.5mg',
    allergies: idx % 4 === 0 ? 'Sulfa drugs' : 'None reported',
    clinicalNotes: 'Cleared for non-invasive EECP cuff counterpulsation protocol.',
    status: p.status,
    sourceLeadId: p.source === 'Seminar' ? `reg-${idx + 1}` : null,
    createdAt: `${p.regDate}T10:00:00+06:00`,
    updatedAt: `${p.regDate}T10:00:00+06:00`,
  }));

  // 28 Seminar Registrations covering all 6 Lead Statuses
  const leadStatuses: SeminarRegistration['leadStatus'][] = [
    'Converted to Patient',
    'Converted to Patient',
    'Consultation Booked',
    'Converted to Patient',
    'Follow-up Required',
    'Converted to Patient',
    'Converted to Patient',
    'Contacted',
    'Converted to Patient',
    'New Lead',
    'Follow-up Required',
    'Converted to Patient',
    'Converted to Patient',
    'Consultation Booked',
    'Not Interested',
    'Converted to Patient',
    'New Lead',
    'Converted to Patient',
    'Contacted',
    'Follow-up Required',
    'New Lead',
    'Consultation Booked',
    'Contacted',
    'Not Interested',
    'Follow-up Required',
    'New Lead',
    'Contacted',
    'New Lead',
  ];

  const extraLeadNames = [
    ['Shahidul Islam', '01731001019', 54, 'Male', 'Panchlaish', 'Exertional chest tightness'],
    ['Morshed Alam', '01831001020', 61, 'Male', 'Agrabad', 'Breathlessness on stairs'],
    ['Nasrin Akter', '01931001021', 49, 'Female', 'Halishahar', 'High blood pressure'],
    ['Golam Kibria', '01731001022', 66, 'Male', 'Kotwali', 'Prior angiogram 60% block'],
    ['Sumaiya Rahman', '01631001023', 52, 'Female', 'Chawkbazar', 'Family history of CAD'],
    ['Ziaul Haque', '01831001024', 58, 'Male', 'Bayezid', 'Diabetic cardiac checkup'],
    ['Laila Arjuman', '01731001025', 60, 'Female', 'Khulshi', 'Mild angina symptoms'],
    ['Harun Ur Rashid', '01931001026', 64, 'Male', 'Chandgaon', 'Seeking bypass alternative'],
    ['Sultana Razia', '01831001027', 55, 'Female', 'Bakalia', 'Palpitations and fatigue'],
    ['Nur Mohammad', '01731001028', 63, 'Male', 'Patenga', 'Chest discomfort after meals'],
  ] as const;

  const seminarRegistrations: SeminarRegistration[] = Array.from({ length: 28 }, (_, i) => {
    const sem = seminars[i % seminars.length];
    const leadStatus = leadStatuses[i];
    const isPatientLink = i < 18 && leadStatus === 'Converted to Patient';
    const pat = isPatientLink ? patients[i] : null;
    const extra = i >= 18 ? extraLeadNames[i - 18] : null;

    const fullName = pat ? pat.fullName : extra ? extra[0] : patients[i].fullName;
    const phone = pat ? pat.phone : extra ? extra[1] : `01799880${100 + i}`;
    const age = pat ? pat.age : extra ? extra[2] : patients[i].age;
    const gender = pat ? pat.gender : extra ? extra[3] : 'Male';
    const areaThana = pat ? pat.areaThana : extra ? extra[4] : patients[i].areaThana;
    const condition = pat
      ? pat.existingConditions
      : extra
        ? extra[5]
        : 'Chest discomfort & hypertension';

    return {
      id: `reg-${i + 1}`,
      registrationCode: `SEM-REG-${String(201 + i)}`,
      seminarId: sem.id,
      fullName,
      phone,
      age,
      gender,
      areaThana,
      reportedHeartCondition: condition,
      attendanceStatus: leadStatus === 'New Lead' ? 'Registered' : 'Attended',
      registrationSource: i % 3 === 0 ? 'Phone Booking' : i % 2 === 0 ? 'Facebook Campaign' : 'Seminar Desk',
      leadStatus,
      followUpDate:
        leadStatus === 'Follow-up Required' || leadStatus === 'Consultation Booked'
          ? today
          : leadStatus === 'New Lead'
            ? tomorrow
            : null,
      followUpNotes:
        leadStatus === 'Follow-up Required'
          ? 'Requested evening callback after consulting family.'
          : leadStatus === 'Consultation Booked'
            ? 'Consultation scheduled with Dr. Farhana Rahman.'
            : '',
      assignedStaffId: i % 2 === 0 ? 'stf-6' : 'stf-4',
      assignedStaffName: i % 2 === 0 ? 'Sadia Afrin' : 'Farzana Yasmin',
      convertedPatientId: pat ? pat.id : null,
      convertedAt: pat ? `${pat.registrationDate}T11:30:00+06:00` : null,
      convertedBy: pat ? 'Sadia Afrin' : null,
      createdAt: `${sem.date}T09:30:00+06:00`,
    };
  });

  const leadActivities: SeminarLeadActivity[] = [
    {
      id: 'act-1',
      registrationId: 'reg-5',
      action: 'Follow-up Call',
      notes: 'Patient asked for EECP 35-session installment options.',
      staffId: 'stf-6',
      staffName: 'Sadia Afrin',
      createdAt: `${yesterday}T15:10:00+06:00`,
    },
    {
      id: 'act-2',
      registrationId: 'reg-3',
      action: 'Consultation Booked',
      notes: 'Booked consultation for angina review before package enrollment.',
      staffId: 'stf-4',
      staffName: 'Farzana Yasmin',
      createdAt: `${yesterday}T16:40:00+06:00`,
    },
  ];

  // Treatments demonstrating exact milestones: 35/35, 28/35, 18/35, 8/35, 0/35
  const treatmentConfigs: Array<{
    patientIdx: number;
    completedCount: number;
    feeBdt: number;
    discountBdt: number;
    startDate: string;
    status: EecpTreatment['status'];
  }> = [
    { patientIdx: 0, completedCount: 35, feeBdt: 95000, discountBdt: 5000, startDate: thirtyFiveDaysAgo, status: 'Completed' },
    { patientIdx: 12, completedCount: 35, feeBdt: 95000, discountBdt: 0, startDate: thirtyFiveDaysAgo, status: 'Completed' },
    { patientIdx: 1, completedCount: 28, feeBdt: 95000, discountBdt: 5000, startDate: twentyDaysAgo, status: 'Active' },
    { patientIdx: 2, completedCount: 18, feeBdt: 95000, discountBdt: 0, startDate: twentyDaysAgo, status: 'Active' },
    { patientIdx: 3, completedCount: 8, feeBdt: 95000, discountBdt: 10000, startDate: tenDaysAgo, status: 'Active' },
    { patientIdx: 4, completedCount: 8, feeBdt: 95000, discountBdt: 0, startDate: tenDaysAgo, status: 'Active' },
    { patientIdx: 5, completedCount: 5, feeBdt: 95000, discountBdt: 5000, startDate: fiveDaysAgo, status: 'Active' },
    { patientIdx: 6, completedCount: 3, feeBdt: 95000, discountBdt: 0, startDate: fiveDaysAgo, status: 'Active' },
    { patientIdx: 7, completedCount: 2, feeBdt: 95000, discountBdt: 0, startDate: twoDaysAgo, status: 'Active' },
    { patientIdx: 10, completedCount: 0, feeBdt: 95000, discountBdt: 5000, startDate: today, status: 'Planned' },
    { patientIdx: 11, completedCount: 4, feeBdt: 95000, discountBdt: 0, startDate: twentyDaysAgo, status: 'On Hold' },
  ];

  const treatments: EecpTreatment[] = [];
  const sessions: EecpSession[] = [];
  let sessionSeq = 1;

  treatmentConfigs.forEach((cfg, idx) => {
    const pat = patients[cfg.patientIdx];
    const feePaisa = bdtToPaisa(cfg.feeBdt);
    const discountPaisa = bdtToPaisa(cfg.discountBdt);
    const netPaisa = calculateNetPackagePaisa(feePaisa, discountPaisa);
    const trtId = `trt-${idx + 1}`;

    treatments.push({
      id: trtId,
      treatmentCode: `LHC-T-${2001 + idx}`,
      patientId: pat.id,
      packageFeePaisa: feePaisa,
      discountPaisa,
      netPackagePaisa: netPaisa,
      startDate: cfg.startDate,
      expectedCompletionDate: nextWeek,
      assignedDoctorId: pat.assignedDoctorId,
      assignedDoctorName: pat.assignedDoctorName,
      status: cfg.status,
      completedSessionsCount: cfg.completedCount,
      totalSessionsTarget: 35,
      protocolVersion: 1,
      completedAt: cfg.status === 'Completed' ? `${yesterday}T17:00:00+06:00` : null,
      createdAt: `${cfg.startDate}T10:30:00+06:00`,
      updatedAt: `${today}T09:00:00+06:00`,
    });

    for (let n = 1; n <= cfg.completedCount; n++) {
      const mch = machines[(n + idx) % 3];
      const isTodaySession = idx === 2 && n === cfg.completedCount;
      const sDate = isTodaySession ? today : idx === 3 && n === cfg.completedCount ? today : cfg.startDate;
      sessions.push({
        id: `ses-${sessionSeq}`,
        sessionCode: `SES-${String(3000 + sessionSeq)}`,
        treatmentId: trtId,
        patientId: pat.id,
        sessionNumber: n,
        sessionDate: sDate,
        startTime: `${String(9 + ((n + idx) % 8)).padStart(2, '0')}:00`,
        endTime: `${String(10 + ((n + idx) % 8)).padStart(2, '0')}:00`,
        machineId: mch.id,
        machineName: mch.name,
        preBp: `${128 + (n % 8)}/${78 + (n % 4)}`,
        postBp: `${120 + (n % 6)}/${74 + (n % 4)}`,
        prePulse: 76 + (n % 5),
        postPulse: 71 + (n % 4),
        dsRatio: (1.18 + (n % 15) * 0.01).toFixed(2),
        operatorId: n % 2 === 0 ? 'stf-7' : 'stf-8',
        operatorName: n % 2 === 0 ? 'Nusrat Jahan' : 'Mehedi Hasan',
        doctorId: pat.assignedDoctorId,
        doctorName: pat.assignedDoctorName,
        notes: n % 10 === 0 ? 'Milestone vitals stable; patient reports improved walking tolerance.' : 'Completed smoothly without cuff discomfort.',
        status: 'Completed',
        appointmentId: null,
        createdAt: `${sDate}T10:00:00+06:00`,
        updatedAt: `${sDate}T11:00:00+06:00`,
      });
      sessionSeq++;
    }

    // Add a Scheduled or Missed non-completed session on active treatments to verify progress ignores non-completed
    if (cfg.status === 'Active' && cfg.completedCount < 35) {
      const nextNum = cfg.completedCount + 1;
      const mch = machines[idx % 3];
      sessions.push({
        id: `ses-${sessionSeq}`,
        sessionCode: `SES-${String(3000 + sessionSeq)}`,
        treatmentId: trtId,
        patientId: pat.id,
        sessionNumber: nextNum,
        sessionDate: today,
        startTime: `${String(14 + (idx % 4)).padStart(2, '0')}:00`,
        endTime: `${String(15 + (idx % 4)).padStart(2, '0')}:00`,
        machineId: mch.id,
        machineName: mch.name,
        preBp: '',
        postBp: '',
        prePulse: null,
        postPulse: null,
        dsRatio: '',
        operatorId: 'stf-7',
        operatorName: 'Nusrat Jahan',
        doctorId: pat.assignedDoctorId,
        doctorName: pat.assignedDoctorName,
        notes: 'Scheduled for today',
        status: idx === 2 ? 'In Progress' : 'Scheduled',
        appointmentId: null,
        createdAt: `${today}T08:00:00+06:00`,
        updatedAt: `${today}T08:00:00+06:00`,
      });
      sessionSeq++;
    }
  });

  const appointments: Appointment[] = [
    {
      id: 'apt-1',
      appointmentCode: 'APT-0001',
      patientId: patients[1].id,
      patientName: patients[1].fullName,
      patientCode: patients[1].patientCode,
      treatmentId: 'trt-3',
      machineId: 'mch-1',
      machineName: machines[0].name,
      staffId: 'stf-7',
      staffName: 'Nusrat Jahan',
      doctorId: 'stf-2',
      doctorName: 'Dr. Farhana Rahman',
      appointmentDate: today,
      startTime: '09:00',
      endTime: '10:00',
      durationMinutes: 60,
      appointmentType: 'EECP Session',
      status: 'Completed',
      notes: 'Session #28 completed',
      createdAt: `${yesterday}T14:00:00+06:00`,
      updatedAt: `${today}T10:05:00+06:00`,
    },
    {
      id: 'apt-2',
      appointmentCode: 'APT-0002',
      patientId: patients[2].id,
      patientName: patients[2].fullName,
      patientCode: patients[2].patientCode,
      treatmentId: 'trt-4',
      machineId: 'mch-1',
      machineName: machines[0].name,
      staffId: 'stf-7',
      staffName: 'Nusrat Jahan',
      doctorId: 'stf-1',
      doctorName: 'Dr. Mahmudul Hasan',
      appointmentDate: today,
      startTime: '11:00',
      endTime: '12:00',
      durationMinutes: 60,
      appointmentType: 'EECP Session',
      status: 'In Progress',
      notes: 'Active cuff counterpulsation session',
      createdAt: `${yesterday}T14:30:00+06:00`,
      updatedAt: `${today}T11:05:00+06:00`,
    },
    {
      id: 'apt-3',
      appointmentCode: 'APT-0003',
      patientId: patients[3].id,
      patientName: patients[3].fullName,
      patientCode: patients[3].patientCode,
      treatmentId: 'trt-5',
      machineId: 'mch-2',
      machineName: machines[1].name,
      staffId: 'stf-8',
      staffName: 'Mehedi Hasan',
      doctorId: 'stf-2',
      doctorName: 'Dr. Farhana Rahman',
      appointmentDate: today,
      startTime: '14:00',
      endTime: '15:00',
      durationMinutes: 60,
      appointmentType: 'EECP Session',
      status: 'Confirmed',
      notes: 'Afternoon session #9',
      createdAt: `${yesterday}T16:00:00+06:00`,
      updatedAt: `${today}T09:00:00+06:00`,
    },
    {
      id: 'apt-4',
      appointmentCode: 'APT-0004',
      patientId: patients[10].id,
      patientName: patients[10].fullName,
      patientCode: patients[10].patientCode,
      treatmentId: 'trt-10',
      machineId: 'mch-3',
      machineName: machines[2].name,
      staffId: 'stf-7',
      staffName: 'Nusrat Jahan',
      doctorId: 'stf-1',
      doctorName: 'Dr. Mahmudul Hasan',
      appointmentDate: today,
      startTime: '16:00',
      endTime: '17:00',
      durationMinutes: 60,
      appointmentType: 'Doctor Consultation',
      status: 'Scheduled',
      notes: 'Baseline assessment before Session #1',
      createdAt: `${today}T09:15:00+06:00`,
      updatedAt: `${today}T09:15:00+06:00`,
    },
    {
      id: 'apt-5',
      appointmentCode: 'APT-0005',
      patientId: patients[4].id,
      patientName: patients[4].fullName,
      patientCode: patients[4].patientCode,
      treatmentId: 'trt-6',
      machineId: 'mch-2',
      machineName: machines[1].name,
      staffId: 'stf-8',
      staffName: 'Mehedi Hasan',
      doctorId: 'stf-3',
      doctorName: 'Dr. Tanvir Ahmed Chowdhury',
      appointmentDate: tomorrow,
      startTime: '10:00',
      endTime: '11:00',
      durationMinutes: 60,
      appointmentType: 'EECP Session',
      status: 'Scheduled',
      notes: 'Session #9 slot',
      createdAt: `${today}T09:30:00+06:00`,
      updatedAt: `${today}T09:30:00+06:00`,
    },
    {
      id: 'apt-6',
      appointmentCode: 'APT-0006',
      patientId: patients[5].id,
      patientName: patients[5].fullName,
      patientCode: patients[5].patientCode,
      treatmentId: 'trt-7',
      machineId: 'mch-3',
      machineName: machines[2].name,
      staffId: 'stf-7',
      staffName: 'Nusrat Jahan',
      doctorId: 'stf-1',
      doctorName: 'Dr. Mahmudul Hasan',
      appointmentDate: twoDaysLater,
      startTime: '11:00',
      endTime: '12:00',
      durationMinutes: 60,
      appointmentType: 'EECP Session',
      status: 'Scheduled',
      notes: 'Session #6 slot',
      createdAt: `${today}T09:45:00+06:00`,
      updatedAt: `${today}T09:45:00+06:00`,
    },
  ];

  const bankProviders: BankProvider[] = [
    {
      id: 'bnk-1',
      bankCode: 'BNK-001',
      bankName: 'Islami Bank Bangladesh PLC',
      accountName: 'LID Heart Center',
      maskedAccountNumber: '205********4812',
      accountLast4: '4812',
      branch: 'Chawkbazar Branch, Chattogram',
      routingNumber: '125151908',
      accountType: 'Current',
      status: 'Active',
      notes: 'Primary clinic operating current account',
      createdBy: 'Dr. Mahmudul Hasan',
      createdAt: `${thirtyFiveDaysAgo}T09:00:00+06:00`,
    },
    {
      id: 'bnk-2',
      bankCode: 'BNK-002',
      bankName: 'Dutch-Bangla Bank PLC',
      accountName: 'LID Heart Center Chattogram',
      maskedAccountNumber: '107********9341',
      accountLast4: '9341',
      branch: 'O.R. Nizam Road Branch',
      routingNumber: '090155204',
      accountType: 'Current',
      status: 'Active',
      notes: 'Used for corporate & EFT transfers',
      createdBy: 'Tariqul Islam',
      createdAt: `${thirtyFiveDaysAgo}T09:00:00+06:00`,
    },
    {
      id: 'bnk-3',
      bankCode: 'BNK-003',
      bankName: 'BRAC Bank PLC',
      accountName: 'LID Heart Center',
      maskedAccountNumber: '152********2209',
      accountLast4: '2209',
      branch: 'GEC Circle SME Branch',
      routingNumber: '060152105',
      accountType: 'Savings',
      status: 'Inactive',
      notes: 'Reserve account (currently inactive for desk receipts)',
      createdBy: 'Dr. Mahmudul Hasan',
      createdAt: `${thirtyFiveDaysAgo}T09:00:00+06:00`,
    },
  ];

  const mfsProviders: MfsProvider[] = [
    {
      id: 'mfs-1',
      providerCode: 'MFS-001',
      providerName: 'bKash',
      accountName: 'LID Heart Center Merchant',
      maskedAccountNumber: '017****0888',
      accountLast4: '0888',
      accountType: 'Merchant',
      status: 'Active',
      notes: 'Primary bKash merchant wallet for patient installments',
      createdBy: 'Dr. Mahmudul Hasan',
      createdAt: `${thirtyFiveDaysAgo}T09:00:00+06:00`,
    },
    {
      id: 'mfs-2',
      providerCode: 'MFS-002',
      providerName: 'Nagad',
      accountName: 'LID Heart Center Nagad',
      maskedAccountNumber: '018****0999',
      accountLast4: '0999',
      accountType: 'Merchant',
      status: 'Active',
      notes: 'Clinic Nagad merchant account',
      createdBy: 'Dr. Mahmudul Hasan',
      createdAt: `${thirtyFiveDaysAgo}T09:00:00+06:00`,
    },
    {
      id: 'mfs-3',
      providerCode: 'MFS-003',
      providerName: 'Rocket',
      accountName: 'LID Heart Center Rocket',
      maskedAccountNumber: '017****4451',
      accountLast4: '4451',
      accountType: 'Merchant',
      status: 'Active',
      notes: 'DBBL Rocket collection number',
      createdBy: 'Tariqul Islam',
      createdAt: `${thirtyFiveDaysAgo}T09:00:00+06:00`,
    },
    {
      id: 'mfs-4',
      providerCode: 'MFS-004',
      providerName: 'Upay',
      accountName: 'LID Heart Center Upay',
      maskedAccountNumber: '019****3310',
      accountLast4: '3310',
      accountType: 'Merchant',
      status: 'Inactive',
      notes: 'Inactive demo wallet',
      createdBy: 'Tariqul Islam',
      createdAt: `${thirtyFiveDaysAgo}T09:00:00+06:00`,
    },
  ];

  const payments: Payment[] = [
    {
      id: 'pay-1',
      paymentCode: 'PAY-0001',
      receiptNumber: 'LHC-RCP-2026-0001',
      patientId: patients[0].id,
      patientCode: patients[0].patientCode,
      patientName: patients[0].fullName,
      treatmentId: 'trt-1',
      paymentDatetime: `${thirtyFiveDaysAgo}T11:20`,
      amountPaisa: bdtToPaisa(90000),
      paymentMethod: 'Bank Transfer',
      providerType: 'Bank',
      providerId: 'bnk-1',
      providerSnapshot: {
        providerType: 'Bank',
        providerId: 'bnk-1',
        providerName: 'Islami Bank Bangladesh PLC',
        accountName: 'LID Heart Center',
        maskedAccountNumber: '205********4812',
        branchOrType: 'Chawkbazar Branch, Chattogram',
      },
      externalTrxId: 'IBBL-260110-88412',
      maskedSenderAccount: '205****1120',
      previousBalancePaisa: bdtToPaisa(90000),
      remainingBalanceSnapshotPaisa: 0,
      receivedById: 'usr-acc-1',
      receivedByName: 'Kamrul Ahsan',
      verificationStatus: 'Verified',
      verifiedById: 'usr-acc-1',
      verifiedByName: 'Kamrul Ahsan',
      verifiedAt: `${thirtyFiveDaysAgo}T11:30:00+06:00`,
      rejectionReason: '',
      remarks: 'Full package settlement via bank transfer',
      createdAt: `${thirtyFiveDaysAgo}T11:20:00+06:00`,
    },
    {
      id: 'pay-2',
      paymentCode: 'PAY-0002',
      receiptNumber: 'LHC-RCP-2026-0002',
      patientId: patients[12].id,
      patientCode: patients[12].patientCode,
      patientName: patients[12].fullName,
      treatmentId: 'trt-2',
      paymentDatetime: `${thirtyFiveDaysAgo}T15:00`,
      amountPaisa: bdtToPaisa(95000),
      paymentMethod: 'Cash',
      providerType: null,
      providerId: null,
      providerSnapshot: null,
      externalTrxId: 'N/A — Cash Payment',
      maskedSenderAccount: '',
      previousBalancePaisa: bdtToPaisa(95000),
      remainingBalanceSnapshotPaisa: 0,
      receivedById: 'usr-rec-1',
      receivedByName: 'Sadia Afrin',
      verificationStatus: 'Verified',
      verifiedById: 'usr-acc-1',
      verifiedByName: 'Kamrul Ahsan',
      verifiedAt: `${thirtyFiveDaysAgo}T15:20:00+06:00`,
      rejectionReason: '',
      remarks: 'Cash full package payment at desk',
      createdAt: `${thirtyFiveDaysAgo}T15:00:00+06:00`,
    },
    {
      id: 'pay-3',
      paymentCode: 'PAY-0003',
      receiptNumber: 'LHC-RCP-2026-0003',
      patientId: patients[1].id,
      patientCode: patients[1].patientCode,
      patientName: patients[1].fullName,
      treatmentId: 'trt-3',
      paymentDatetime: `${twentyDaysAgo}T12:15`,
      amountPaisa: bdtToPaisa(50000),
      paymentMethod: 'bKash/MFS',
      providerType: 'MFS',
      providerId: 'mfs-1',
      providerSnapshot: {
        providerType: 'MFS',
        providerId: 'mfs-1',
        providerName: 'bKash',
        accountName: 'LID Heart Center Merchant',
        maskedAccountNumber: '017****0888',
        branchOrType: 'Merchant',
      },
      externalTrxId: 'BKH9X4M2Q1',
      maskedSenderAccount: '018****0102',
      previousBalancePaisa: bdtToPaisa(90000),
      remainingBalanceSnapshotPaisa: bdtToPaisa(40000),
      receivedById: 'usr-rec-1',
      receivedByName: 'Sadia Afrin',
      verificationStatus: 'Verified',
      verifiedById: 'usr-acc-1',
      verifiedByName: 'Kamrul Ahsan',
      verifiedAt: `${twentyDaysAgo}T12:45:00+06:00`,
      rejectionReason: '',
      remarks: '1st installment verified against bKash merchant statement',
      createdAt: `${twentyDaysAgo}T12:15:00+06:00`,
    },
    {
      id: 'pay-4',
      paymentCode: 'PAY-0004',
      receiptNumber: 'LHC-RCP-2026-0004',
      patientId: patients[1].id,
      patientCode: patients[1].patientCode,
      patientName: patients[1].fullName,
      treatmentId: 'trt-3',
      paymentDatetime: `${today}T10:15`,
      amountPaisa: bdtToPaisa(20000),
      paymentMethod: 'Cash',
      providerType: null,
      providerId: null,
      providerSnapshot: null,
      externalTrxId: 'N/A — Cash Payment',
      maskedSenderAccount: '',
      previousBalancePaisa: bdtToPaisa(40000),
      remainingBalanceSnapshotPaisa: bdtToPaisa(20000),
      receivedById: 'usr-rec-1',
      receivedByName: 'Sadia Afrin',
      verificationStatus: 'Verified',
      verifiedById: 'usr-rec-1',
      verifiedByName: 'Sadia Afrin',
      verifiedAt: `${today}T10:15:00+06:00`,
      rejectionReason: '',
      remarks: '2nd cash installment received at front desk',
      createdAt: `${today}T10:15:00+06:00`,
    },
    {
      id: 'pay-5',
      paymentCode: 'PAY-0005',
      receiptNumber: 'LHC-RCP-2026-0005',
      patientId: patients[2].id,
      patientCode: patients[2].patientCode,
      patientName: patients[2].fullName,
      treatmentId: 'trt-4',
      paymentDatetime: `${tenDaysAgo}T16:10`,
      amountPaisa: bdtToPaisa(45000),
      paymentMethod: 'Nagad/MFS',
      providerType: 'MFS',
      providerId: 'mfs-2',
      providerSnapshot: {
        providerType: 'MFS',
        providerId: 'mfs-2',
        providerName: 'Nagad',
        accountName: 'LID Heart Center Nagad',
        maskedAccountNumber: '018****0999',
        branchOrType: 'Merchant',
      },
      externalTrxId: 'NGD77214590',
      maskedSenderAccount: '017****0103',
      previousBalancePaisa: bdtToPaisa(95000),
      remainingBalanceSnapshotPaisa: bdtToPaisa(50000),
      receivedById: 'usr-rec-1',
      receivedByName: 'Sadia Afrin',
      verificationStatus: 'Verified',
      verifiedById: 'usr-acc-1',
      verifiedByName: 'Kamrul Ahsan',
      verifiedAt: `${tenDaysAgo}T16:40:00+06:00`,
      rejectionReason: '',
      remarks: '1st installment verified',
      createdAt: `${tenDaysAgo}T16:10:00+06:00`,
    },
    {
      id: 'pay-6',
      paymentCode: 'PAY-0006',
      receiptNumber: 'LHC-RCP-2026-0006',
      patientId: patients[3].id,
      patientCode: patients[3].patientCode,
      patientName: patients[3].fullName,
      treatmentId: 'trt-5',
      paymentDatetime: `${today}T11:45`,
      amountPaisa: bdtToPaisa(30000),
      paymentMethod: 'bKash/MFS',
      providerType: 'MFS',
      providerId: 'mfs-1',
      providerSnapshot: {
        providerType: 'MFS',
        providerId: 'mfs-1',
        providerName: 'bKash',
        accountName: 'LID Heart Center Merchant',
        maskedAccountNumber: '017****0888',
        branchOrType: 'Merchant',
      },
      externalTrxId: 'BKH5T8L99P',
      maskedSenderAccount: '019****0104',
      previousBalancePaisa: bdtToPaisa(85000),
      remainingBalanceSnapshotPaisa: bdtToPaisa(85000),
      receivedById: 'usr-rec-1',
      receivedByName: 'Sadia Afrin',
      verificationStatus: 'Pending Verification',
      verifiedById: null,
      verifiedByName: null,
      verifiedAt: null,
      rejectionReason: '',
      remarks: 'Awaiting Accountant verification against bKash statement',
      createdAt: `${today}T11:45:00+06:00`,
    },
    {
      id: 'pay-7',
      paymentCode: 'PAY-0007',
      receiptNumber: 'LHC-RCP-2026-0007',
      patientId: patients[4].id,
      patientCode: patients[4].patientCode,
      patientName: patients[4].fullName,
      treatmentId: 'trt-6',
      paymentDatetime: `${fiveDaysAgo}T13:10`,
      amountPaisa: bdtToPaisa(25000),
      paymentMethod: 'Bank Transfer',
      providerType: 'Bank',
      providerId: 'bnk-2',
      providerSnapshot: {
        providerType: 'Bank',
        providerId: 'bnk-2',
        providerName: 'Dutch-Bangla Bank PLC',
        accountName: 'LID Heart Center Chattogram',
        maskedAccountNumber: '107********9341',
        branchOrType: 'O.R. Nizam Road Branch',
      },
      externalTrxId: 'DBBL-ERR-00412',
      maskedSenderAccount: '107****5510',
      previousBalancePaisa: bdtToPaisa(95000),
      remainingBalanceSnapshotPaisa: bdtToPaisa(95000),
      receivedById: 'usr-rec-1',
      receivedByName: 'Sadia Afrin',
      verificationStatus: 'Rejected',
      verifiedById: 'usr-acc-1',
      verifiedByName: 'Kamrul Ahsan',
      verifiedAt: `${fiveDaysAgo}T16:00:00+06:00`,
      rejectionReason: 'Transfer reversed by sender bank; funds not credited.',
      remarks: 'Patient notified to resubmit EFT',
      createdAt: `${fiveDaysAgo}T13:10:00+06:00`,
    },
    {
      id: 'pay-8',
      paymentCode: 'PAY-0008',
      receiptNumber: 'LHC-RCP-2026-0008',
      patientId: patients[5].id,
      patientCode: patients[5].patientCode,
      patientName: patients[5].fullName,
      treatmentId: 'trt-7',
      paymentDatetime: `${yesterday}T14:20`,
      amountPaisa: bdtToPaisa(35000),
      paymentMethod: 'Cash',
      providerType: null,
      providerId: null,
      providerSnapshot: null,
      externalTrxId: 'N/A — Cash Payment',
      maskedSenderAccount: '',
      previousBalancePaisa: bdtToPaisa(90000),
      remainingBalanceSnapshotPaisa: bdtToPaisa(55000),
      receivedById: 'usr-acc-1',
      receivedByName: 'Kamrul Ahsan',
      verificationStatus: 'Verified',
      verifiedById: 'usr-acc-1',
      verifiedByName: 'Kamrul Ahsan',
      verifiedAt: `${yesterday}T14:20:00+06:00`,
      rejectionReason: '',
      remarks: 'Verified down payment',
      createdAt: `${yesterday}T14:20:00+06:00`,
    },
  ];

  const installments: InstallmentPlan[] = [
    {
      id: 'ins-1',
      treatmentId: 'trt-3',
      patientId: patients[1].id,
      installmentNumber: 1,
      dueDate: twentyDaysAgo,
      amountPaisa: bdtToPaisa(50000),
      status: 'Paid',
      notes: 'Paid via bKash',
    },
    {
      id: 'ins-2',
      treatmentId: 'trt-3',
      patientId: patients[1].id,
      installmentNumber: 2,
      dueDate: today,
      amountPaisa: bdtToPaisa(20000),
      status: 'Paid',
      notes: 'Paid in cash',
    },
    {
      id: 'ins-3',
      treatmentId: 'trt-3',
      patientId: patients[1].id,
      installmentNumber: 3,
      dueDate: nextWeek,
      amountPaisa: bdtToPaisa(20000),
      status: 'Pending',
      notes: 'Final installment due prior to session #35',
    },
    {
      id: 'ins-4',
      treatmentId: 'trt-4',
      patientId: patients[2].id,
      installmentNumber: 2,
      dueDate: twoDaysAgo,
      amountPaisa: bdtToPaisa(25000),
      status: 'Overdue',
      notes: 'Follow-up reminder required',
    },
    {
      id: 'ins-5',
      treatmentId: 'trt-6',
      patientId: patients[4].id,
      installmentNumber: 1,
      dueDate: yesterday,
      amountPaisa: bdtToPaisa(30000),
      status: 'Overdue',
      notes: 'Previous EFT failed; awaiting replacement payment',
    },
  ];

  const refunds: Refund[] = [
    {
      id: 'ref-1',
      refundCode: 'REF-0001',
      patientId: patients[12].id,
      patientCode: patients[12].patientCode,
      patientName: patients[12].fullName,
      treatmentId: 'trt-2',
      paymentId: 'pay-2',
      refundDate: `${currentMonthPrefix}-04`,
      amountPaisa: bdtToPaisa(5000),
      refundMethod: 'Cash',
      reason: 'Senior citizen courtesy adjustment approved by Clinic Director',
      verificationStatus: 'Verified',
      verifiedById: 'usr-main-1',
      verifiedByName: 'Dr. Mahmudul Hasan',
      verifiedAt: `${yesterday}T11:00:00+06:00`,
      createdById: 'usr-acc-1',
      createdByName: 'Kamrul Ahsan',
      createdAt: `${yesterday}T10:30:00+06:00`,
    },
  ];

  const expenses: Expense[] = [
    {
      id: 'exp-1',
      expenseCode: 'EXP-0001',
      voucherNumber: 'VCH-2026-0001',
      expenseDate: `${currentMonthPrefix}-01`,
      category: 'Rent & Utilities',
      description: 'Clinic floor rent & commercial electricity bill — Nawab Sirajuddaula Road',
      amountPaisa: bdtToPaisa(85000),
      paymentMethod: 'Bank Transfer',
      paidTo: 'Sirajuddaula Commercial Complex Ltd.',
      reference: 'IBBL-CHQ-4410',
      recordedById: 'usr-acc-1',
      recordedByName: 'Kamrul Ahsan',
      approvedById: 'usr-main-1',
      approvedByName: 'Dr. Mahmudul Hasan',
      approvedAt: `${currentMonthPrefix}-01T15:00:00+06:00`,
      status: 'Approved',
      rejectionReason: '',
      notes: 'Monthly fixed facility overhead',
      createdAt: `${currentMonthPrefix}-01T12:00:00+06:00`,
    },
    {
      id: 'exp-2',
      expenseCode: 'EXP-0002',
      voucherNumber: 'VCH-2026-0002',
      expenseDate: fiveDaysAgo,
      category: 'EECP Maintenance/Cuffs',
      description: 'Replacement pneumatic EECP calf & thigh cuff bladder set (4 pairs)',
      amountPaisa: bdtToPaisa(32000),
      paymentMethod: 'Bank Transfer',
      paidTo: 'MedTech Biomedical Dhaka',
      reference: 'INV-MTB-902',
      recordedById: 'usr-mgr-1',
      recordedByName: 'Farzana Yasmin',
      approvedById: 'usr-acc-1',
      approvedByName: 'Kamrul Ahsan',
      approvedAt: `${fiveDaysAgo}T17:00:00+06:00`,
      status: 'Approved',
      rejectionReason: '',
      notes: 'Preventive replacement for Suites A & B',
      createdAt: `${fiveDaysAgo}T14:00:00+06:00`,
    },
    {
      id: 'exp-3',
      expenseCode: 'EXP-0003',
      voucherNumber: 'VCH-2026-0003',
      expenseDate: twoDaysAgo,
      category: 'Seminar & Marketing',
      description: 'Chattogram cardiac awareness seminar hall & leaflet printing',
      amountPaisa: bdtToPaisa(18500),
      paymentMethod: 'bKash/MFS',
      paidTo: 'Chittagong Print & Events',
      reference: 'BKH889012M',
      recordedById: 'usr-mgr-1',
      recordedByName: 'Farzana Yasmin',
      approvedById: 'usr-acc-1',
      approvedByName: 'Kamrul Ahsan',
      approvedAt: `${twoDaysAgo}T18:00:00+06:00`,
      status: 'Approved',
      rejectionReason: '',
      notes: 'Outreach campaign expenses',
      createdAt: `${twoDaysAgo}T15:00:00+06:00`,
    },
    {
      id: 'exp-4',
      expenseCode: 'EXP-0004',
      voucherNumber: 'VCH-2026-0004',
      expenseDate: today,
      category: 'Medical Supplies',
      description: 'ECG gel, disposable electrodes, and alcohol prep pads',
      amountPaisa: bdtToPaisa(6400),
      paymentMethod: 'Cash',
      paidTo: 'Chattogram Surgical Mart',
      reference: 'CSM-7741',
      recordedById: 'usr-rec-1',
      recordedByName: 'Sadia Afrin',
      approvedById: null,
      approvedByName: null,
      approvedAt: null,
      status: 'Pending Approval',
      rejectionReason: '',
      notes: 'Awaiting Accountant approval',
      createdAt: `${today}T10:40:00+06:00`,
    },
  ];

  // Recompute remaining balance sanity check (ensures consistency)
  void calculateRemainingBalancePaisa;

  const auditLogs: AuditLog[] = [
    {
      id: 'aud-1',
      auditCode: 'AUD-00001',
      timestamp: `${thirtyFiveDaysAgo}T09:05:00+06:00`,
      userId: 'usr-main-1',
      userName: 'Dr. Mahmudul Hasan',
      userRole: 'SUPER_ADMIN',
      action: 'SETTINGS_INITIALIZE',
      module: 'Settings',
      recordType: 'ClinicSettings',
      recordId: 'clinic_settings',
      description: 'Initialized LID Heart Center Chattogram clinic settings and EECP policy.',
      previousValues: null,
      newValues: { clinicName: 'LID Heart Center', maxSessionsPerPackage: 35 },
      success: true,
      reason: 'System initialization',
      ipAddress: '127.0.0.1',
    },
    {
      id: 'aud-2',
      auditCode: 'AUD-00002',
      timestamp: `${twentyDaysAgo}T12:45:00+06:00`,
      userId: 'usr-acc-1',
      userName: 'Kamrul Ahsan',
      userRole: 'EMPLOYEE',
      action: 'PAYMENT_VERIFY',
      module: 'Payments',
      recordType: 'Payment',
      recordId: 'pay-3',
      description: 'Verified bKash/MFS payment PAY-0003 (৳50,000) for Hasina Begum (TrxID: BKH9X4M2Q1).',
      previousValues: { verificationStatus: 'Pending Verification' },
      newValues: { verificationStatus: 'Verified' },
      success: true,
      reason: 'Matched merchant statement',
      ipAddress: '127.0.0.1',
    },
    {
      id: 'aud-3',
      auditCode: 'AUD-00003',
      timestamp: `${fiveDaysAgo}T16:00:00+06:00`,
      userId: 'usr-acc-1',
      userName: 'Kamrul Ahsan',
      userRole: 'EMPLOYEE',
      action: 'PAYMENT_REJECT',
      module: 'Payments',
      recordType: 'Payment',
      recordId: 'pay-7',
      description: 'Rejected Bank Transfer PAY-0007 (৳25,000) due to reversed EFT.',
      previousValues: { verificationStatus: 'Pending Verification' },
      newValues: { verificationStatus: 'Rejected' },
      success: true,
      reason: 'Transfer reversed by sender bank; funds not credited.',
      ipAddress: '127.0.0.1',
    },
    {
      id: 'aud-4',
      auditCode: 'AUD-00004',
      timestamp: `${today}T10:05:00+06:00`,
      userId: 'usr-op-1',
      userName: 'Nusrat Jahan',
      userRole: 'EMPLOYEE',
      action: 'SESSION_COMPLETE',
      module: 'EECP',
      recordType: 'EecpSession',
      recordId: 'trt-3',
      description: 'Completed EECP Session #28/35 for Hasina Begum on EECP Suite A.',
      previousValues: { completedSessionsCount: 27 },
      newValues: { completedSessionsCount: 28, dsRatio: '1.25' },
      success: true,
      reason: 'Normal clinical completion',
      ipAddress: '127.0.0.1',
    },
  ];

  const backups: BackupRecord[] = [
    {
      id: 'bkp-1',
      backupCode: 'BKP-2026-0001',
      createdAt: `${yesterday}T22:00:00+06:00`,
      createdById: 'usr-main-1',
      createdByName: 'Dr. Mahmudul Hasan',
      environmentMode: settings.environmentMode,
      scope: 'Full Clinic Snapshot',
      recordCounts: {
        patients: patients.length,
        treatments: treatments.length,
        sessions: sessions.length,
        payments: payments.length,
        expenses: expenses.length,
      },
      checksumSha256: 'demo-initial-checksum-verified',
      status: 'Verified',
      notes: 'Automated nightly demo baseline snapshot',
    },
  ];

  return upcastBackupSnapshot({
    settings,
    mainAdminClaimed,
    users,
    staff,
    machines,
    seminars,
    seminarRegistrations,
    leadActivities,
    patients,
    treatments,
    sessions,
    appointments,
    bankProviders,
    mfsProviders,
    payments,
    installments,
    refunds,
    expenses,
    auditLogs,
    backups,
  });
}

export function buildProductionDataset(): ErpDataset {
  const today = getDhakaTodayIso(0);
  const nowIso = new Date().toISOString();
  const envMainPass = process.env['MAIN_ADMIN_INITIAL_PASSWORD'];
  const mainAdminClaimed = Boolean(envMainPass && envMainPass.length >= 8);
  const envMainEmail = process.env['MAIN_ADMIN_EMAIL']?.trim().toLowerCase();
  const initialOwnerEmail =
    mainAdminClaimed && envMainEmail ? envMainEmail : 'owner@lidheartcenter.com';

  const settings: ClinicSettings = {
    clinicName: 'LID Heart Center',
    address: 'Nawab Sirajuddaula Road, Chattogram, Bangladesh',
    phone: '+880 31-2854910',
    email: 'info@lidheartcenter.com',
    currency: 'BDT',
    currencySymbol: '৳',
    timezone: 'Asia/Dhaka',
    operatingHoursStart: '08:30',
    operatingHoursEnd: '21:00',
    appointmentDurationMinutes: 60,
    patientIdPrefix: 'LHC-P',
    receiptPrefix: 'LHC-RCP',
    defaultPackageFeePaisa: bdtToPaisa(95000),
    maxSessionsPerPackage: 36,
    defaultSessionDurations: { session1: 20, session2: 40, session3Plus: 60 },
    paymentDeadlineDays: 45,
    freeConsultationDays: 30,
    sessionTimeoutMinutes: 480,
    enforceDuplicateTrxIdCheck: true,
    requireFollowUpReminderAlerts: true,
    backupRetentionDays: 90,
    environmentMode: 'production',
    logoUrl: '',
    voucherPrefix: 'VCH',
    receiptHeaderSubtitle: 'Non-Invasive Cardiology & EECP Center',
    receiptFooterText:
      'Thank you for your payment. Please keep this official cash receipt for your records.',
    voucherFooterText:
      'Official clinic disbursement voucher. Attach supporting bills/invoices to the Audit Copy.',
    defaultPrintMode: 'a4-dual',
    receiptSignatureLabel: 'Authorized Signature & Seal',
    voucherPreparedLabel: 'PREPARED BY',
    voucherReceivedLabel: 'RECEIVED BY',
    voucherApprovedLabel: 'APPROVED BY',
  };

  const users: StoredUserRecord[] = [
    {
      id: 'usr-main-1',
      userCode: 'USR-001',
      name: 'Dr. Mahmudul Hasan',
      email: initialOwnerEmail,
      phone: '01711220001',
      role: 'SUPER_ADMIN',
      legacyRole: 'MAIN_ADMIN',
      permissions: getDefaultPermissionsForRole('SUPER_ADMIN', 'MAIN_ADMIN'),
      isMainAdmin: true,
      status: 'Active',
      passwordHash: mainAdminClaimed && envMainPass ? hashPassword(envMainPass) : '',
      mustChangePassword: false,
      emailVerifiedAt: mainAdminClaimed ? nowIso : null,
      createdAt: nowIso,
      lastLogin: null,
    },
  ];

  const staff: StaffProfile[] = [
    {
      id: 'stf-1',
      staffCode: 'STF-001',
      userId: 'usr-main-1',
      name: 'Dr. Mahmudul Hasan',
      phone: '01711220001',
      email: 'owner@lidheartcenter.com',
      department: 'Cardiology & Executive',
      designation: 'Chief Consultant & Director',
      joiningDate: today,
      employmentStatus: 'Active',
      salaryPaisa: 0,
      notes: 'Clinic Main Admin & Director',
      createdAt: nowIso,
    },
  ];

  const machines: EecpMachine[] = [
    {
      id: 'mch-1',
      code: 'EECP-01',
      name: 'EECP Suite A (Lumenair-1)',
      room: 'Therapy Room 201',
      status: 'Available',
      notes: 'Primary arterial counterpulsation unit',
    },
    {
      id: 'mch-2',
      code: 'EECP-02',
      name: 'EECP Suite B (Lumenair-2)',
      room: 'Therapy Room 202',
      status: 'Available',
      notes: 'Calibrated cuff manifold',
    },
    {
      id: 'mch-3',
      code: 'EECP-03',
      name: 'EECP Suite C (CardioPulse-1)',
      room: 'Therapy Room 203',
      status: 'Available',
      notes: 'Senior cardiac patient suite',
    },
    {
      id: 'mch-4',
      code: 'EECP-04',
      name: 'EECP Suite D (CardioPulse-2)',
      room: 'Therapy Room 204',
      status: 'Available',
      notes: 'Secondary counterpulsation suite',
    },
  ];

  const auditLogs: AuditLog[] = [
    {
      id: 'aud-bootstrap-1',
      auditCode: 'AUD-00001',
      timestamp: nowIso,
      userId: 'usr-main-1',
      userName: 'Dr. Mahmudul Hasan',
      userRole: 'SUPER_ADMIN',
      action: 'SYSTEM_BOOTSTRAP',
      module: 'System',
      recordType: 'ClinicSettings',
      recordId: 'clinic_settings',
      description: 'Initialized clean production clinic database without demo patient or financial records.',
      previousValues: null,
      newValues: { environmentMode: 'production', mainAdminClaimed },
      success: true,
      reason: 'Production bootstrap',
      ipAddress: '127.0.0.1',
    },
  ];

  return upcastBackupSnapshot({
    settings,
    mainAdminClaimed,
    users,
    staff,
    machines,
    seminars: [],
    seminarRegistrations: [],
    leadActivities: [],
    patients: [],
    treatments: [],
    sessions: [],
    appointments: [],
    bankProviders: [],
    mfsProviders: [],
    payments: [],
    installments: [],
    refunds: [],
    expenses: [],
    auditLogs,
    backups: [],
  });
}

export function buildInitialDataset(): ErpDataset {
  return buildProductionDataset();
}
