import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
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
  maxSessionsPerPackage: integer('max_sessions_per_package').notNull().default(36),
  defaultSessionDurations: jsonb('default_session_durations')
    .$type<{ session1: number; session2: number; session3Plus: number }>()
    .notNull()
    .default({ session1: 20, session2: 40, session3Plus: 60 }),
  paymentDeadlineDays: integer('payment_deadline_days').notNull().default(45),
  freeConsultationDays: integer('free_consultation_days').notNull().default(30),
  sessionTimeoutMinutes: integer('session_timeout_minutes').notNull().default(480),
  enforceDuplicateTrxIdCheck: boolean('enforce_duplicate_trx_id_check').notNull().default(true),
  requireFollowUpReminderAlerts: boolean('require_follow_up_reminder_alerts').notNull().default(true),
  backupRetentionDays: integer('backup_retention_days').notNull().default(90),
  environmentMode: text('environment_mode').notNull().default('demo'),
  logoUrl: text('logo_url').notNull().default(''),
  voucherPrefix: text('voucher_prefix').notNull().default('VCH'),
  receiptHeaderSubtitle: text('receipt_header_subtitle')
    .notNull()
    .default('Non-Invasive Cardiology & EECP Center'),
  receiptFooterText: text('receipt_footer_text')
    .notNull()
    .default('Thank you for your payment. Please keep this official cash receipt for your records.'),
  voucherFooterText: text('voucher_footer_text')
    .notNull()
    .default('Official clinic disbursement voucher. Attach supporting bills/invoices to the Audit Copy.'),
  defaultPrintMode: text('default_print_mode').notNull().default('a4-dual'),
  receiptSignatureLabel: text('receipt_signature_label')
    .notNull()
    .default('Authorized Signature & Seal'),
  voucherPreparedLabel: text('voucher_prepared_label').notNull().default('PREPARED BY'),
  voucherReceivedLabel: text('voucher_received_label').notNull().default('RECEIVED BY'),
  voucherApprovedLabel: text('voucher_approved_label').notNull().default('APPROVED BY'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const documentSequences = pgTable(
  'document_sequences',
  {
    docType: text('doc_type').notNull(),
    businessDate: text('business_date').notNull(),
    lastSerial: integer('last_serial').notNull().default(0),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.docType, table.businessDate] })],
);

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
    legacyRole: text('legacy_role'),
    permissions: jsonb('permissions').$type<string[]>().notNull(),
    isMainAdmin: boolean('is_main_admin').notNull().default(false),
    status: text('status').notNull().default('Active'),
    dateOfBirth: text('date_of_birth'),
    gender: text('gender').notNull().default(''),
    address: text('address').notNull().default(''),
    areaLocation: text('area_location').notNull().default(''),
    emergencyContactName: text('emergency_contact_name').notNull().default(''),
    emergencyContactPhone: text('emergency_contact_phone').notNull().default(''),
    profilePhotoPath: text('profile_photo_path'),
    profilePhotoMime: text('profile_photo_mime'),
    profilePhotoUpdatedAt: timestamp('profile_photo_updated_at'),
    mustChangePassword: boolean('must_change_password').notNull().default(false),
    emailVerifiedAt: timestamp('email_verified_at'),
    permissionVersion: integer('permission_version').notNull().default(1),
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

export const cabins = pgTable(
  'cabins',
  {
    id: text('id').primaryKey(),
    cabinNumber: text('cabin_number').notNull().unique(),
    cabinName: text('cabin_name').notNull(),
    cabinType: text('cabin_type').notNull(),
    status: text('status').notNull().default('Available'),
    notes: text('notes').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('idx_cabins_type_status').on(table.cabinType, table.status)],
);

export const doctors = pgTable(
  'doctors',
  {
    id: text('id').primaryKey(),
    doctorCode: text('doctor_code').notNull().unique(),
    staffProfileId: text('staff_profile_id').references(() => staffProfiles.id, {
      onDelete: 'set null',
    }),
    legacyStaffId: text('legacy_staff_id').unique(),
    name: text('name').notNull(),
    phone: text('phone').notNull(),
    specialization: text('specialization').notNull().default('Cardiology'),
    qualification: text('qualification').notNull().default(''),
    bmdcNumber: text('bmdc_number').notNull().default(''),
    workingDays: text('working_days').notNull().default(''),
    workingHours: text('working_hours').notNull().default(''),
    consultationFeePaisa: integer('consultation_fee_paisa').notNull().default(0),
    renewalFeePaisa: integer('renewal_fee_paisa').notNull().default(0),
    availability: text('availability').notNull().default(''),
    defaultCabinId: text('default_cabin_id').references(() => cabins.id, {
      onDelete: 'set null',
    }),
    status: text('status').notNull().default('Active'),
    notes: text('notes').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_doctors_status').on(table.status),
    index('idx_doctors_staff_profile').on(table.staffProfileId),
  ],
);

export const expenseCategories = pgTable(
  'expense_categories',
  {
    id: text('id').primaryKey(),
    code: text('code').notNull().unique(),
    name: text('name').notNull().unique(),
    description: text('description').notNull().default(''),
    isSystem: boolean('is_system').notNull().default(false),
    status: text('status').notNull().default('Active'),
    createdBy: text('created_by').notNull().default('System'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('idx_expense_categories_status').on(table.status)],
);

export const eecpMachines = pgTable('eecp_machines', {
  id: text('id').primaryKey(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  room: text('room').notNull(),
  cabinId: text('cabin_id').references(() => cabins.id, { onDelete: 'set null' }),
  model: text('model').notNull().default(''),
  serialNumber: text('serial_number').notNull().default(''),
  status: text('status').notNull().default('Available'),
  notes: text('notes').notNull().default(''),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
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
    assignedDoctorRecordId: text('assigned_doctor_record_id').references(() => doctors.id, {
      onDelete: 'set null',
    }),
    firstConsultationDate: text('first_consultation_date'),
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
    doctorId: text('doctor_id').references(() => doctors.id, { onDelete: 'set null' }),
    protocolVersion: integer('protocol_version').notNull().default(1),
    paymentDeadlineDate: text('payment_deadline_date'),
    originalPaymentDeadlineDate: text('original_payment_deadline_date'),
    serviceEnrollmentId: text('service_enrollment_id').references(
      (): AnyPgColumn => serviceEnrollments.id,
      { onDelete: 'set null' },
    ),
    status: text('status').notNull().default('Active'),
    completedSessionsCount: integer('completed_sessions_count').notNull().default(0),
    totalSessionsTarget: integer('total_sessions_target').notNull().default(35),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [index('idx_treatments_patient').on(table.patientId)],
);

export const serviceEnrollments = pgTable(
  'service_enrollments',
  {
    id: text('id').primaryKey(),
    enrollmentCode: text('enrollment_code').notNull().unique(),
    patientId: text('patient_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'restrict' }),
    serviceType: text('service_type').notNull(),
    legacyTreatmentId: text('legacy_treatment_id')
      .unique()
      .references(() => eecpTreatments.id, { onDelete: 'restrict' }),
    assignedDoctorId: text('assigned_doctor_id').references(() => doctors.id, {
      onDelete: 'set null',
    }),
    legacyDoctorStaffId: text('legacy_doctor_staff_id').references(() => staffProfiles.id, {
      onDelete: 'set null',
    }),
    packageFeePaisa: integer('package_fee_paisa').notNull(),
    discountPaisa: integer('discount_paisa').notNull().default(0),
    netPackagePaisa: integer('net_package_paisa').notNull(),
    startDate: text('start_date').notNull(),
    expectedCompletionDate: text('expected_completion_date').notNull(),
    paymentDeadlineDate: text('payment_deadline_date').notNull(),
    originalPaymentDeadlineDate: text('original_payment_deadline_date').notNull(),
    paymentDeadlineExtendedAt: timestamp('payment_deadline_extended_at'),
    paymentDeadlineExtensionReason: text('payment_deadline_extension_reason').notNull().default(''),
    paymentDeadlineExtendedBy: text('payment_deadline_extended_by'),
    targetSessions: integer('target_sessions'),
    completedSessionsCount: integer('completed_sessions_count').notNull().default(0),
    protocolVersion: integer('protocol_version').notNull().default(2),
    status: text('status').notNull().default('Active'),
    notes: text('notes').notNull().default(''),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_service_enrollments_patient').on(table.patientId),
    index('idx_service_enrollments_service_status').on(table.serviceType, table.status),
    index('idx_service_enrollments_deadline').on(table.paymentDeadlineDate),
  ],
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
    protocolVersion: integer('protocol_version').notNull().default(1),
    expectedDurationMinutes: integer('expected_duration_minutes'),
    preBp: text('pre_bp').notNull().default(''),
    postBp: text('post_bp').notNull().default(''),
    prePulse: integer('pre_pulse'),
    postPulse: integer('post_pulse'),
    dsRatio: text('ds_ratio').notNull().default(''),
    operatorId: text('operator_id').references(() => staffProfiles.id, { onDelete: 'set null' }),
    doctorId: text('doctor_id').references(() => staffProfiles.id, { onDelete: 'set null' }),
    doctorRecordId: text('doctor_record_id').references(() => doctors.id, { onDelete: 'set null' }),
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
    serviceEnrollmentId: text('service_enrollment_id').references(() => serviceEnrollments.id, {
      onDelete: 'set null',
    }),
    machineId: text('machine_id').references(() => eecpMachines.id, { onDelete: 'restrict' }),
    cabinId: text('cabin_id').references(() => cabins.id, { onDelete: 'set null' }),
    staffId: text('staff_id').references(() => staffProfiles.id, { onDelete: 'set null' }),
    doctorId: text('doctor_id').references(() => staffProfiles.id, { onDelete: 'set null' }),
    doctorRecordId: text('doctor_record_id').references(() => doctors.id, { onDelete: 'set null' }),
    appointmentDate: text('appointment_date').notNull(),
    startTime: text('start_time').notNull(),
    endTime: text('end_time').notNull(),
    durationMinutes: integer('duration_minutes').notNull().default(60),
    appointmentType: text('appointment_type').notNull().default('EECP Session'),
    serviceType: text('service_type'),
    sessionNumber: integer('session_number'),
    feePolicyApplied: text('fee_policy_applied'),
    consultationFeePaisa: integer('consultation_fee_paisa').notNull().default(0),
    feeWaived: boolean('fee_waived').notNull().default(false),
    feeWaiverReason: text('fee_waiver_reason').notNull().default(''),
    status: text('status').notNull().default('Scheduled'),
    notes: text('notes').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_appointments_date').on(table.appointmentDate),
    index('idx_appointments_machine_date').on(table.machineId, table.appointmentDate),
    index('idx_appointments_cabin_date').on(table.cabinId, table.appointmentDate),
    index('idx_appointments_doctor_date').on(table.doctorRecordId, table.appointmentDate),
  ],
);

export const detoxSessions = pgTable(
  'detox_sessions',
  {
    id: text('id').primaryKey(),
    sessionCode: text('session_code').notNull().unique(),
    enrollmentId: text('enrollment_id')
      .notNull()
      .references(() => serviceEnrollments.id, { onDelete: 'restrict' }),
    patientId: text('patient_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'restrict' }),
    sessionNumber: integer('session_number').notNull(),
    sessionDate: text('session_date').notNull(),
    startTime: text('start_time').notNull(),
    endTime: text('end_time').notNull(),
    cabinId: text('cabin_id').references(() => cabins.id, { onDelete: 'set null' }),
    doctorId: text('doctor_id').references(() => doctors.id, { onDelete: 'set null' }),
    staffId: text('staff_id').references(() => staffProfiles.id, { onDelete: 'set null' }),
    detoxRegimen: text('detox_regimen').notNull().default(''),
    vitalsNotes: text('vitals_notes').notNull().default(''),
    notes: text('notes').notNull().default(''),
    status: text('status').notNull().default('Scheduled'),
    appointmentId: text('appointment_id').references(() => appointments.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_detox_sessions_enrollment').on(table.enrollmentId),
    index('idx_detox_sessions_date').on(table.sessionDate),
    uniqueIndex('uq_detox_completed_session_per_enrollment')
      .on(table.enrollmentId, table.sessionNumber)
      .where(sql`${table.status} = 'Completed'`),
  ],
);

export const dietCards = pgTable(
  'diet_cards',
  {
    id: text('id').primaryKey(),
    cardCode: text('card_code').notNull().unique(),
    enrollmentId: text('enrollment_id')
      .notNull()
      .references(() => serviceEnrollments.id, { onDelete: 'restrict' }),
    patientId: text('patient_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'restrict' }),
    assignedDoctorId: text('assigned_doctor_id').references(() => doctors.id, {
      onDelete: 'set null',
    }),
    title: text('title').notNull(),
    startDate: text('start_date').notNull(),
    reviewDate: text('review_date'),
    endDate: text('end_date'),
    mealPlan: jsonb('meal_plan').$type<Record<string, unknown>>().notNull().default({}),
    dietaryRestrictions: text('dietary_restrictions').notNull().default(''),
    clinicalGoals: text('clinical_goals').notNull().default(''),
    status: text('status').notNull().default('Active'),
    notes: text('notes').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_diet_cards_enrollment').on(table.enrollmentId),
    index('idx_diet_cards_patient').on(table.patientId),
  ],
);

export const dietDailyLogs = pgTable(
  'diet_daily_logs',
  {
    id: text('id').primaryKey(),
    dietCardId: text('diet_card_id')
      .notNull()
      .references(() => dietCards.id, { onDelete: 'cascade' }),
    enrollmentId: text('enrollment_id')
      .notNull()
      .references(() => serviceEnrollments.id, { onDelete: 'cascade' }),
    patientId: text('patient_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'cascade' }),
    logDate: text('log_date').notNull(),
    adherenceStatus: text('adherence_status').notNull(),
    mealsSummary: jsonb('meals_summary').$type<Record<string, unknown>>().notNull().default({}),
    weightKgTenths: integer('weight_kg_tenths'),
    bpReading: text('bp_reading').notNull().default(''),
    symptomsNotes: text('symptoms_notes').notNull().default(''),
    notes: text('notes').notNull().default(''),
    recordedById: text('recorded_by_id'),
    recordedByName: text('recorded_by_name').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_diet_daily_logs_patient_date').on(table.patientId, table.logDate),
    uniqueIndex('uq_diet_daily_log_card_date').on(table.dietCardId, table.logDate),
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
    treatmentId: text('treatment_id').references(() => eecpTreatments.id, { onDelete: 'restrict' }),
    serviceEnrollmentId: text('service_enrollment_id').references(() => serviceEnrollments.id, {
      onDelete: 'restrict',
    }),
    serviceType: text('service_type').notNull().default('EECP'),
    appointmentId: text('appointment_id').references(() => appointments.id, {
      onDelete: 'set null',
    }),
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
    receivedByCode: text('received_by_code'),
    referringDoctorName: text('referring_doctor_name').notNull().default(''),
    printCount: integer('print_count').notNull().default(0),
    lastPrintedAt: timestamp('last_printed_at'),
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
    index('idx_payments_enrollment').on(table.serviceEnrollmentId),
    uniqueIndex('uq_payments_provider_trx_id')
      .on(table.providerType, table.providerId, sql`UPPER(${table.externalTrxId})`)
      .where(sql`${table.providerId} IS NOT NULL AND ${table.externalTrxId} <> 'N/A — Cash Payment'`),
  ],
);

export const installmentPlans = pgTable(
  'installment_plans',
  {
    id: text('id').primaryKey(),
    treatmentId: text('treatment_id').references(() => eecpTreatments.id, { onDelete: 'cascade' }),
    serviceEnrollmentId: text('service_enrollment_id').references(() => serviceEnrollments.id, {
      onDelete: 'cascade',
    }),
    patientId: text('patient_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'cascade' }),
    installmentNumber: integer('installment_number').notNull(),
    dueDate: text('due_date').notNull(),
    amountPaisa: integer('amount_paisa').notNull(),
    isLegacy: boolean('is_legacy').notNull().default(true),
    status: text('status').notNull().default('Pending'),
    notes: text('notes').notNull().default(''),
  },
  (table) => [index('idx_installments_enrollment').on(table.serviceEnrollmentId)],
);

export const refunds = pgTable(
  'refunds',
  {
    id: text('id').primaryKey(),
    refundCode: text('refund_code').notNull().unique(),
    patientId: text('patient_id')
      .notNull()
      .references(() => patients.id, { onDelete: 'restrict' }),
    treatmentId: text('treatment_id').references(() => eecpTreatments.id, { onDelete: 'restrict' }),
    serviceEnrollmentId: text('service_enrollment_id').references(() => serviceEnrollments.id, {
      onDelete: 'restrict',
    }),
    serviceType: text('service_type').notNull().default('EECP'),
    appointmentId: text('appointment_id').references(() => appointments.id, {
      onDelete: 'set null',
    }),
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
  },
  (table) => [index('idx_refunds_enrollment').on(table.serviceEnrollmentId)],
);

export const expenses = pgTable(
  'expenses',
  {
    id: text('id').primaryKey(),
    expenseCode: text('expense_code').notNull().unique(),
    voucherNumber: text('voucher_number').notNull().unique(),
    expenseDate: text('expense_date').notNull(),
    category: text('category').notNull(),
    categoryId: text('category_id')
      .notNull()
      .references(() => expenseCategories.id, { onDelete: 'restrict' }),
    description: text('description').notNull(),
    amountPaisa: integer('amount_paisa').notNull(),
    paymentMethod: text('payment_method').notNull(),
    cashSource: text('cash_source').notNull().default('Counter Cash'),
    paidTo: text('paid_to').notNull(),
    payeePhone: text('payee_phone').notNull().default(''),
    reference: text('reference').notNull().default(''),
    recordedById: text('recorded_by_id').notNull(),
    recordedByName: text('recorded_by_name').notNull(),
    recordedByCode: text('recorded_by_code'),
    printCount: integer('print_count').notNull().default(0),
    lastPrintedAt: timestamp('last_printed_at'),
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
    index('idx_expenses_category').on(table.categoryId),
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

export const emailVerificationOtps = pgTable(
  'email_verification_otps',
  {
    id: text('id').primaryKey(),
    purpose: text('purpose').notNull(),
    email: text('email').notNull(),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    pendingName: text('pending_name'),
    pendingPhone: text('pending_phone'),
    pendingPasswordHash: text('pending_password_hash'),
    otpHash: text('otp_hash').notNull(),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    expiresAt: timestamp('expires_at').notNull(),
    consumedAt: timestamp('consumed_at'),
    invalidatedAt: timestamp('invalidated_at'),
    resendAvailableAt: timestamp('resend_available_at').notNull(),
    requestedIp: text('requested_ip').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_email_otp_email_purpose').on(table.email, table.purpose, table.createdAt),
    index('idx_email_otp_expires').on(table.expiresAt),
  ],
);

export const passwordResetTokens = pgTable(
  'password_reset_tokens',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    purpose: text('purpose').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    usedAt: timestamp('used_at'),
    requestedIp: text('requested_ip').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_password_reset_user').on(table.userId, table.createdAt),
    index('idx_password_reset_expires').on(table.expiresAt),
  ],
);

export const accountRecoveryEvents = pgTable(
  'account_recovery_events',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    email: text('email').notNull(),
    eventType: text('event_type').notNull(),
    success: boolean('success').notNull(),
    ipAddress: text('ip_address').notNull().default(''),
    reason: text('reason').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_recovery_events_email').on(table.email, table.createdAt),
    index('idx_recovery_events_created').on(table.createdAt),
  ],
);

