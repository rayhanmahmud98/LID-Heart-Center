import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const clinicSettings = pgTable('clinic_settings', {
  id: serial('id').primaryKey(),
  clinicName: text('clinic_name').notNull(),
  address: text('address').notNull(),
  phone: text('phone').notNull(),
  email: text('email').notNull(),
  currency: text('currency').notNull().default('BDT'),
  currencySymbol: text('currency_symbol').notNull().default('৳'),
  timezone: text('timezone').notNull().default('Asia/Dhaka'),
  operatingHoursStart: text('operating_hours_start').notNull().default('08:30'),
  operatingHoursEnd: text('operating_hours_end').notNull().default('21:00'),
  appointmentDurationMinutes: integer('appointment_duration_minutes').notNull().default(60),
  patientIdPrefix: text('patient_id_prefix').notNull().default('LHC-P'),
  receiptPrefix: text('receipt_prefix').notNull().default('LHC-RCP'),
  defaultPackageFeePaisa: integer('default_package_fee_paisa').notNull().default(9500000),
  maxSessionsPerPackage: integer('max_sessions_per_package').notNull().default(35),
  sessionTimeoutMinutes: integer('session_timeout_minutes').notNull().default(480),
  enforceDuplicateTrxIdCheck: boolean('enforce_duplicate_trx_id_check').notNull().default(true),
  requireFollowUpReminderAlerts: boolean('require_follow_up_reminder_alerts').notNull().default(true),
  backupRetentionDays: integer('backup_retention_days').notNull().default(90),
  environmentMode: text('environment_mode').notNull().default('demo'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    userCode: text('user_code').notNull().unique(),
    name: text('name').notNull(),
    email: text('email').notNull().unique(),
    phone: text('phone').notNull(),
    passwordHash: text('password_hash').notNull(),
    role: text('role').notNull(),
    permissions: jsonb('permissions').$type<string[]>().notNull(),
    isMainAdmin: boolean('is_main_admin').notNull().default(false),
    status: text('status').notNull().default('Active'),
    lastLogin: timestamp('last_login'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_users_role').on(table.role),
    index('idx_users_status').on(table.status),
    uniqueIndex('uq_single_main_admin')
      .on(table.isMainAdmin)
      .where(sql`${table.isMainAdmin} = TRUE`),
  ],
);

export const userSessions = pgTable(
  'user_sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    ipAddress: text('ip_address').notNull().default(''),
    expiresAt: timestamp('expires_at').notNull(),
    revokedAt: timestamp('revoked_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('idx_user_sessions_user').on(table.userId)],
);

export const staffProfiles = pgTable(
  'staff_profiles',
  {
    id: text('id').primaryKey(),
    staffCode: text('staff_code').notNull().unique(),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    phone: text('phone').notNull(),
    email: text('email').notNull().default(''),
    department: text('department').notNull(),
    designation: text('designation').notNull(),
    joiningDate: text('joining_date').notNull(),
    employmentStatus: text('employment_status').notNull().default('Active'),
    salaryPaisa: integer('salary_paisa').notNull().default(0),
    notes: text('notes').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('idx_staff_department').on(table.department)],
);

export const eecpMachines = pgTable('eecp_machines', {
  id: text('id').primaryKey(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  room: text('room').notNull(),
  status: text('status').notNull().default('Available'),
  notes: text('notes').notNull().default(''),
});

export const seminars = pgTable(
  'seminars',
  {
    id: text('id').primaryKey(),
    seminarCode: text('seminar_code').notNull().unique(),
    title: text('title').notNull(),
    date: text('date').notNull(),
    time: text('time').notNull(),
    venue: text('venue').notNull(),
    speaker: text('speaker').notNull(),
    organizer: text('organizer').notNull(),
    status: text('status').notNull().default('Upcoming'),
    description: text('description').notNull().default(''),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('idx_seminars_date').on(table.date)],
);

export const patients = pgTable(
  'patients',
  {
    id: text('id').primaryKey(),
    patientCode: text('patient_code').notNull().unique(),
    fullName: text('full_name').notNull(),
    phone: text('phone').notNull(),
    dateOfBirth: text('date_of_birth'),
    age: integer('age').notNull(),
    gender: text('gender').notNull(),
    address: text('address').notNull(),
    areaThana: text('area_thana').notNull(),
    emergencyContact: text('emergency_contact').notNull(),
    registrationDate: text('registration_date').notNull(),
    registrationSource: text('registration_source').notNull(),
    referralSource: text('referral_source').notNull().default(''),
    assignedDoctorId: text('assigned_doctor_id').references(() => staffProfiles.id, {
      onDelete: 'set null',
    }),
    medicalHistory: text('medical_history').notNull().default(''),
    existingConditions: text('existing_conditions').notNull().default(''),
    currentMedications: text('current_medications').notNull().default(''),
    allergies: text('allergies').notNull().default(''),
    clinicalNotes: text('clinical_notes').notNull().default(''),
    status: text('status').notNull().default('Active'),
    sourceLeadId: text('source_lead_id'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_patients_phone').on(table.phone),
    index('idx_patients_name').on(table.fullName),
    index('idx_patients_status').on(table.status),
  ],
);

export const seminarRegistrations = pgTable(
  'seminar_registrations',
  {
    id: text('id').primaryKey(),
    registrationCode: text('registration_code').notNull().unique(),
    seminarId: text('seminar_id')
      .notNull()
      .references(() => seminars.id, { onDelete: 'cascade' }),
    fullName: text('full_name').notNull(),
    phone: text('phone').notNull(),
    age: integer('age').notNull(),
    gender: text('gender').notNull().default('Not Collected'),
    areaThana: text('area_thana').notNull(),
    reportedHeartCondition: text('reported_heart_condition').notNull().default(''),
    attendanceStatus: text('attendance_status').notNull().default('Registered'),
    registrationSource: text('registration_source').notNull().default('Seminar Desk'),
    leadStatus: text('lead_status').notNull().default('New Lead'),
    followUpDate: text('follow_up_date'),
    followUpNotes: text('follow_up_notes').notNull().default(''),
    assignedStaffId: text('assigned_staff_id').references(() => staffProfiles.id, {
      onDelete: 'set null',
    }),
    convertedPatientId: text('converted_patient_id').references(() => patients.id, {
      onDelete: 'set null',
    }),
    convertedAt: timestamp('converted_at'),
    convertedBy: text('converted_by'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_seminar_reg_seminar').on(table.seminarId),
    index('idx_seminar_reg_lead_status').on(table.leadStatus),
    index('idx_seminar_reg_phone').on(table.phone),
  ],
);

export const seminarLeadActivities = pgTable('seminar_lead_activities', {
  id: text('id').primaryKey(),
  registrationId: text('registration_id')
    .notNull()
    .references(() => seminarRegistrations.id, { onDelete: 'cascade' }),
  action: text('action').notNull(),
  notes: text('notes').notNull().default(''),
  staffId: text('staff_id').notNull(),
  staffName: text('staff_name').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const eecpTreatments = pgTable(
  'eecp_treatments',
  {
    id: text('id').primaryKey(),
    treatmentCode: text('treatment_code').notNull().unique(),
    patientId: text('patient_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'restrict' }),
    packageFeePaisa: integer('package_fee_paisa').notNull(),
    discountPaisa: integer('discount_paisa').notNull().default(0),
    netPackagePaisa: integer('net_package_paisa').notNull(),
    startDate: text('start_date').notNull(),
    expectedCompletionDate: text('expected_completion_date').notNull(),
    assignedDoctorId: text('assigned_doctor_id').references(() => staffProfiles.id, {
      onDelete: 'set null',
    }),
    status: text('status').notNull().default('Active'),
    completedSessionsCount: integer('completed_sessions_count').notNull().default(0),
    totalSessionsTarget: integer('total_sessions_target').notNull().default(35),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('idx_treatments_patient').on(table.patientId)],
);

export const eecpSessions = pgTable(
  'eecp_sessions',
  {
    id: text('id').primaryKey(),
    sessionCode: text('session_code').notNull().unique(),
    treatmentId: text('treatment_id')
      .notNull()
      .references(() => eecpTreatments.id, { onDelete: 'restrict' }),
    patientId: text('patient_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'restrict' }),
    sessionNumber: integer('session_number').notNull(),
    sessionDate: text('session_date').notNull(),
    startTime: text('start_time').notNull(),
    endTime: text('end_time').notNull(),
    machineId: text('machine_id')
      .notNull()
      .references(() => eecpMachines.id, { onDelete: 'restrict' }),
    preBp: text('pre_bp').notNull().default(''),
    postBp: text('post_bp').notNull().default(''),
    prePulse: integer('pre_pulse'),
    postPulse: integer('post_pulse'),
    dsRatio: text('ds_ratio').notNull().default(''),
    operatorId: text('operator_id').references(() => staffProfiles.id, { onDelete: 'set null' }),
    doctorId: text('doctor_id').references(() => staffProfiles.id, { onDelete: 'set null' }),
    notes: text('notes').notNull().default(''),
    status: text('status').notNull().default('Scheduled'),
    appointmentId: text('appointment_id'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_eecp_sessions_treatment').on(table.treatmentId),
    index('idx_eecp_sessions_date').on(table.sessionDate),
    uniqueIndex('uq_eecp_completed_session_per_treatment')
      .on(table.treatmentId, table.sessionNumber)
      .where(sql`${table.status} = 'Completed'`),
  ],
);

export const appointments = pgTable(
  'appointments',
  {
    id: text('id').primaryKey(),
    appointmentCode: text('appointment_code').notNull().unique(),
    patientId: text('patient_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'restrict' }),
    treatmentId: text('treatment_id').references(() => eecpTreatments.id, { onDelete: 'set null' }),
    machineId: text('machine_id')
      .notNull()
      .references(() => eecpMachines.id, { onDelete: 'restrict' }),
    staffId: text('staff_id').references(() => staffProfiles.id, { onDelete: 'set null' }),
    doctorId: text('doctor_id').references(() => staffProfiles.id, { onDelete: 'set null' }),
    appointmentDate: text('appointment_date').notNull(),
    startTime: text('start_time').notNull(),
    endTime: text('end_time').notNull(),
    durationMinutes: integer('duration_minutes').notNull().default(60),
    appointmentType: text('appointment_type').notNull().default('EECP Session'),
    status: text('status').notNull().default('Scheduled'),
    notes: text('notes').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_appointments_date').on(table.appointmentDate),
    index('idx_appointments_machine_date').on(table.machineId, table.appointmentDate),
  ],
);

export const bankProviders = pgTable('bank_providers', {
  id: text('id').primaryKey(),
  bankCode: text('bank_code').notNull().unique(),
  bankName: text('bank_name').notNull(),
  accountName: text('account_name').notNull(),
  maskedAccountNumber: text('masked_account_number').notNull(),
  accountLast4: text('account_last4').notNull(),
  branch: text('branch').notNull(),
  routingNumber: text('routing_number').notNull().default(''),
  accountType: text('account_type').notNull().default('Current'),
  status: text('status').notNull().default('Active'),
  notes: text('notes').notNull().default(''),
  createdBy: text('created_by').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const mfsProviders = pgTable('mfs_providers', {
  id: text('id').primaryKey(),
  providerCode: text('provider_code').notNull().unique(),
  providerName: text('provider_name').notNull(),
  accountName: text('account_name').notNull(),
  maskedAccountNumber: text('masked_account_number').notNull(),
  accountLast4: text('account_last4').notNull(),
  accountType: text('account_type').notNull().default('Merchant'),
  status: text('status').notNull().default('Active'),
  notes: text('notes').notNull().default(''),
  createdBy: text('created_by').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const payments = pgTable(
  'payments',
  {
    id: text('id').primaryKey(),
    paymentCode: text('payment_code').notNull().unique(),
    receiptNumber: text('receipt_number').notNull().unique(),
    patientId: text('patient_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'restrict' }),
    treatmentId: text('treatment_id')
      .notNull()
      .references(() => eecpTreatments.id, { onDelete: 'restrict' }),
    paymentDatetime: text('payment_datetime').notNull(),
    amountPaisa: integer('amount_paisa').notNull(),
    paymentMethod: text('payment_method').notNull(),
    providerType: text('provider_type'),
    providerId: text('provider_id'),
    providerSnapshot: jsonb('provider_snapshot').$type<Record<string, unknown> | null>(),
    externalTrxId: text('external_trx_id').notNull(),
    maskedSenderAccount: text('masked_sender_account').notNull().default(''),
    previousBalancePaisa: integer('previous_balance_paisa').notNull(),
    remainingBalanceSnapshotPaisa: integer('remaining_balance_snapshot_paisa').notNull(),
    receivedById: text('received_by_id').notNull(),
    receivedByName: text('received_by_name').notNull(),
    verificationStatus: text('verification_status').notNull().default('Pending Verification'),
    verifiedById: text('verified_by_id'),
    verifiedByName: text('verified_by_name'),
    verifiedAt: timestamp('verified_at'),
    rejectionReason: text('rejection_reason').notNull().default(''),
    remarks: text('remarks').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_payments_patient').on(table.patientId),
    index('idx_payments_status').on(table.verificationStatus),
    uniqueIndex('uq_payments_provider_trx_id')
      .on(table.providerType, table.providerId, sql`UPPER(${table.externalTrxId})`)
      .where(sql`${table.providerId} IS NOT NULL AND ${table.externalTrxId} <> 'N/A — Cash Payment'`),
  ],
);

export const installmentPlans = pgTable('installment_plans', {
  id: text('id').primaryKey(),
  treatmentId: text('treatment_id')
    .notNull()
    .references(() => eecpTreatments.id, { onDelete: 'cascade' }),
  patientId: text('patient_id')
    .notNull()
    .references(() => patients.id, { onDelete: 'cascade' }),
  installmentNumber: integer('installment_number').notNull(),
  dueDate: text('due_date').notNull(),
  amountPaisa: integer('amount_paisa').notNull(),
  status: text('status').notNull().default('Pending'),
  notes: text('notes').notNull().default(''),
});

export const refunds = pgTable('refunds', {
  id: text('id').primaryKey(),
  refundCode: text('refund_code').notNull().unique(),
  patientId: text('patient_id')
    .notNull()
    .references(() => patients.id, { onDelete: 'restrict' }),
  treatmentId: text('treatment_id')
    .notNull()
    .references(() => eecpTreatments.id, { onDelete: 'restrict' }),
  paymentId: text('payment_id').references(() => payments.id, { onDelete: 'set null' }),
  refundDate: text('refund_date').notNull(),
  amountPaisa: integer('amount_paisa').notNull(),
  refundMethod: text('refund_method').notNull(),
  reason: text('reason').notNull(),
  verificationStatus: text('verification_status').notNull().default('Pending Verification'),
  verifiedById: text('verified_by_id'),
  verifiedByName: text('verified_by_name'),
  verifiedAt: timestamp('verified_at'),
  createdById: text('created_by_id').notNull(),
  createdByName: text('created_by_name').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const expenses = pgTable(
  'expenses',
  {
    id: text('id').primaryKey(),
    expenseCode: text('expense_code').notNull().unique(),
    voucherNumber: text('voucher_number').notNull().unique(),
    expenseDate: text('expense_date').notNull(),
    category: text('category').notNull(),
    description: text('description').notNull(),
    amountPaisa: integer('amount_paisa').notNull(),
    paymentMethod: text('payment_method').notNull(),
    paidTo: text('paid_to').notNull(),
    reference: text('reference').notNull().default(''),
    recordedById: text('recorded_by_id').notNull(),
    recordedByName: text('recorded_by_name').notNull(),
    approvedById: text('approved_by_id'),
    approvedByName: text('approved_by_name'),
    approvedAt: timestamp('approved_at'),
    status: text('status').notNull().default('Pending Approval'),
    rejectionReason: text('rejection_reason').notNull().default(''),
    notes: text('notes').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_expenses_date').on(table.expenseDate),
    index('idx_expenses_status').on(table.status),
  ],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: text('id').primaryKey(),
    auditCode: text('audit_code').notNull().unique(),
    timestamp: timestamp('timestamp').defaultNow().notNull(),
    userId: text('user_id'),
    userName: text('user_name').notNull(),
    userRole: text('user_role').notNull(),
    action: text('action').notNull(),
    module: text('module').notNull(),
    recordType: text('record_type').notNull(),
    recordId: text('record_id').notNull(),
    description: text('description').notNull(),
    previousValues: jsonb('previous_values').$type<Record<string, unknown> | null>(),
    newValues: jsonb('new_values').$type<Record<string, unknown> | null>(),
    success: boolean('success').notNull(),
    reason: text('reason').notNull().default(''),
    ipAddress: text('ip_address').notNull().default(''),
  },
  (table) => [
    index('idx_audit_module').on(table.module),
    index('idx_audit_timestamp').on(table.timestamp),
    index('idx_audit_record').on(table.recordId),
  ],
);

export const backups = pgTable('backups', {
  id: text('id').primaryKey(),
  backupCode: text('backup_code').notNull().unique(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  createdById: text('created_by_id').notNull(),
  createdByName: text('created_by_name').notNull(),
  environmentMode: text('environment_mode').notNull(),
  scope: text('scope').notNull(),
  recordCounts: jsonb('record_counts').$type<Record<string, number>>().notNull(),
  checksumSha256: text('checksum_sha256').notNull(),
  status: text('status').notNull().default('Verified'),
  notes: text('notes').notNull().default(''),
  snapshotData: jsonb('snapshot_data').$type<Record<string, unknown>>(),
});
