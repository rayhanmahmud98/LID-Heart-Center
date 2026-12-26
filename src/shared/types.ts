export type CanonicalUserRole = 'SUPER_ADMIN' | 'ADMIN' | 'MANAGER' | 'EMPLOYEE';

export type LegacyUserRole =
  | 'MAIN_ADMIN'
  | 'SYSTEM_ADMIN'
  | 'CLINIC_MANAGER'
  | 'RECEPTIONIST'
  | 'ACCOUNTANT'
  | 'DOCTOR'
  | 'EECP_OPERATOR';

export type UserRole = CanonicalUserRole;

export type ServiceType = 'EECP' | 'DETOX' | 'DIET_CARD';
export type AppointmentServiceType = ServiceType | 'CONSULTATION';
export type AppointmentFeePolicy = 'Free First Month' | 'Renewal Fee' | 'Not Applicable';

export type CabinType = 'EECP' | 'Consultation' | 'Detox' | 'General';
export type CabinStatus = 'Available' | 'Occupied' | 'Maintenance' | 'Inactive';
export type DoctorStatus = 'Active' | 'Inactive';
export type ExpenseCategoryStatus = 'Active' | 'Inactive';
export type DietAdherenceStatus = 'Followed' | 'Partial' | 'Missed';

export type AccountStatus = 'Active' | 'Inactive' | 'Suspended';
export type EmploymentStatus = 'Active' | 'On Leave' | 'Resigned' | 'Terminated';

export type PermissionKey =
  | 'dashboard.view'
  | 'seminars.view'
  | 'seminars.manage'
  | 'leads.convert'
  | 'users.view'
  | 'users.create'
  | 'users.edit'
  | 'users.deactivate'
  | 'users.permissions.manage'
  | 'patients.view'
  | 'patients.create'
  | 'patients.edit'
  | 'patients.archive'
  | 'eecp.view'
  | 'eecp.create'
  | 'eecp.record_session'
  | 'eecp.correct_session'
  | 'eecp.manage_machines'
  | 'detox.view'
  | 'detox.create'
  | 'detox.edit'
  | 'detox.record_session'
  | 'detox.correct_session'
  | 'diet.view'
  | 'diet.create'
  | 'diet.edit_plan'
  | 'diet.record_daily_log'
  | 'diet.review'
  | 'diet.print'
  | 'doctors.view'
  | 'doctors.manage'
  | 'doctors.fees.manage'
  | 'cabins.view'
  | 'cabins.manage'
  | 'expenses.view'
  | 'expenses.create'
  | 'expenses.edit'
  | 'expenses.approve'
  | 'expenses.categories.manage'
  | 'payments.view'
  | 'payments.create'
  | 'payments.verify'
  | 'payments.refund'
  | 'providers.view'
  | 'providers.manage'
  | 'appointments.view'
  | 'appointments.create'
  | 'appointments.edit'
  | 'appointments.cancel'
  | 'staff.view'
  | 'staff.manage'
  | 'staff.view_salary'
  | 'reports.view'
  | 'reports.export'
  | 'settings.manage'
  | 'backup.manage'
  | 'audit.view';

export interface PermissionGroup {
  id: string;
  label: string;
  permissions: Array<{
    key: PermissionKey;
    label: string;
    superAdminOnly?: boolean;
  }>;
}

export interface ConsultationEntitlementResult {
  anchorDate: string | null;
  freeWindowEndDate: string | null;
  feePolicyApplied: AppointmentFeePolicy;
  consultationFeePaisa: number;
  isFreeFirstMonth: boolean;
}

export interface PaymentDeadlineStatus {
  deadlineDate: string;
  originalDeadlineDate: string;
  asOfDate: string;
  daysRemaining: number;
  remainingBalancePaisa: number;
  isOverdue: boolean;
  isExtended: boolean;
}

export type SeminarStatus = 'Upcoming' | 'Ongoing' | 'Completed' | 'Cancelled';
export type AttendanceStatus = 'Registered' | 'Attended' | 'Absent';
export type LeadStatus =
  | 'New Lead'
  | 'Contacted'
  | 'Follow-up Required'
  | 'Consultation Booked'
  | 'Converted to Patient'
  | 'Not Interested';

export type PatientStatus =
  | 'Active'
  | 'Treatment Completed'
  | 'On Hold'
  | 'Discontinued'
  | 'Archived';

export type TreatmentStatus =
  | 'Planned'
  | 'Active'
  | 'On Hold'
  | 'Completed'
  | 'Discontinued';

export type SessionStatus =
  | 'Scheduled'
  | 'In Progress'
  | 'Completed'
  | 'Cancelled'
  | 'Missed';

export type MachineStatus = 'Available' | 'In Use' | 'Maintenance' | 'Inactive';

export type AppointmentStatus =
  | 'Scheduled'
  | 'Confirmed'
  | 'In Progress'
  | 'Completed'
  | 'Cancelled'
  | 'No Show';

export type PaymentMethod =
  | 'Cash'
  | 'bKash/MFS'
  | 'Nagad/MFS'
  | 'Bank Transfer'
  | 'Card/POS'
  | 'Other';

export type PaymentVerificationStatus = 'Pending Verification' | 'Verified' | 'Rejected';
export type InstallmentStatus = 'Pending' | 'Paid' | 'Overdue' | 'Waived';
export type RefundStatus = 'Pending Verification' | 'Verified' | 'Rejected';
export type ProviderStatus = 'Active' | 'Inactive';

export type ExpenseCategory =
  | 'Staff Salaries'
  | 'Doctor Honorarium'
  | 'Rent & Utilities'
  | 'EECP Maintenance/Cuffs'
  | 'Seminar & Marketing'
  | 'Medical Supplies'
  | 'Office Supplies'
  | 'Transportation'
  | 'Other Administration';

export type ExpenseStatus = 'Pending Approval' | 'Approved' | 'Rejected';
export type ExpenseCashSource = 'Counter Cash' | 'Petty Cash';
export type DocumentPrintMode = 'a4-dual' | 'a5-single';

export interface UserRecord {
  id: string;
  userCode: string;
  name: string;
  email: string;
  phone: string;
  role: UserRole;
  legacyRole?: string | null;
  permissions: PermissionKey[];
  isMainAdmin: boolean;
  status: AccountStatus;
  dateOfBirth?: string | null;
  gender?: '' | 'Male' | 'Female' | 'Other' | 'Prefer not to say';
  address?: string;
  areaLocation?: string;
  emergencyContactName?: string;
  emergencyContactPhone?: string;
  profilePhotoUrl?: string | null;
  profilePhotoUpdatedAt?: string | null;
  mustChangePassword?: boolean;
  emailVerifiedAt?: string | null;
  permissionVersion?: number;
  createdAt: string;
  lastLogin: string | null;
}

export type OtpPurpose = 'SUPER_ADMIN_SETUP' | 'SUPER_ADMIN_RECOVERY';
export type PasswordResetPurpose = 'SUPER_ADMIN_RECOVERY';

export interface EmailVerificationOtpRecord {
  id: string;
  purpose: OtpPurpose;
  email: string;
  userId: string | null;
  pendingName: string | null;
  pendingPhone: string | null;
  pendingPasswordHash: string | null;
  otpHash: string;
  attempts: number;
  maxAttempts: number;
  expiresAt: string;
  consumedAt: string | null;
  invalidatedAt: string | null;
  resendAvailableAt: string;
  requestedIp: string;
  createdAt: string;
}

export interface PasswordResetTokenRecord {
  id: string;
  userId: string;
  tokenHash: string;
  purpose: PasswordResetPurpose;
  expiresAt: string;
  usedAt: string | null;
  requestedIp: string;
  createdAt: string;
}

export interface AccountRecoveryEventRecord {
  id: string;
  userId: string | null;
  email: string;
  eventType: string;
  success: boolean;
  ipAddress: string;
  reason: string;
  createdAt: string;
}

export interface UserProfileAccountInfo {
  userId: string;
  userCode: string;
  employeeId: string | null;
  role: CanonicalUserRole;
  roleLabel: string;
  department: string | null;
  designation: string | null;
  status: AccountStatus;
  joiningDate: string | null;
  createdAt: string;
  lastLogin: string | null;
  isMainAdmin: boolean;
}

export interface ProfileActivityItem {
  id: string;
  auditCode: string;
  timestamp: string;
  action: string;
  module: string;
  description: string;
  success: boolean;
  ipAddress: string;
}

export interface UserProfilePayload {
  user: UserRecord;
  accountInfo: UserProfileAccountInfo;
  photoStorage: {
    backend: 'local-disk';
    configuredViaEnv: boolean;
    directoryHint: string;
    persistentWarning: string | null;
  };
}

export interface StaffProfile {
  id: string;
  staffCode: string;
  userId: string | null;
  name: string;
  phone: string;
  email: string;
  department: string;
  designation: string;
  joiningDate: string;
  employmentStatus: EmploymentStatus;
  salaryPaisa?: number;
  notes: string;
  createdAt: string;
}

export interface Cabin {
  id: string;
  cabinNumber: string;
  cabinName: string;
  cabinType: CabinType;
  status: CabinStatus;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface Doctor {
  id: string;
  doctorCode: string;
  staffProfileId: string | null;
  legacyStaffId: string | null;
  name: string;
  phone: string;
  specialization: string;
  qualification?: string;
  bmdcNumber?: string;
  workingDays?: string;
  workingHours?: string;
  consultationFeePaisa: number;
  renewalFeePaisa: number;
  availability: string;
  defaultCabinId: string | null;
  status: DoctorStatus;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface ExpenseCategoryRecord {
  id: string;
  code: string;
  name: string;
  description: string;
  isSystem: boolean;
  status: ExpenseCategoryStatus;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface EecpMachine {
  id: string;
  code: string;
  name: string;
  room: string;
  cabinId?: string | null;
  model?: string;
  serialNumber?: string;
  status: MachineStatus;
  notes: string;
  updatedAt?: string;
}

export interface Seminar {
  id: string;
  seminarCode: string;
  title: string;
  date: string;
  time: string;
  venue: string;
  speaker: string;
  organizer: string;
  status: SeminarStatus;
  description: string;
  createdBy: string;
  createdAt: string;
}

export interface SeminarLeadActivity {
  id: string;
  registrationId: string;
  action: string;
  notes: string;
  staffId: string;
  staffName: string;
  createdAt: string;
}

export interface SeminarRegistration {
  id: string;
  registrationCode: string;
  seminarId: string;
  fullName: string;
  phone: string;
  age: number;
  gender: 'Male' | 'Female' | 'Other' | 'Not Collected';
  areaThana: string;
  reportedHeartCondition: string;
  attendanceStatus: AttendanceStatus;
  registrationSource: string;
  leadStatus: LeadStatus;
  followUpDate: string | null;
  followUpNotes: string;
  assignedStaffId: string | null;
  assignedStaffName: string | null;
  convertedPatientId: string | null;
  convertedAt: string | null;
  convertedBy: string | null;
  createdAt: string;
}

export interface Patient {
  id: string;
  patientCode: string;
  fullName: string;
  phone: string;
  dateOfBirth: string | null;
  age: number;
  gender: 'Male' | 'Female' | 'Other';
  address: string;
  areaThana: string;
  emergencyContact: string;
  registrationDate: string;
  registrationSource: string;
  referralSource: string;
  assignedDoctorId: string | null;
  assignedDoctorRecordId?: string | null;
  assignedDoctorName: string | null;
  firstConsultationDate?: string | null;
  medicalHistory: string;
  existingConditions: string;
  currentMedications: string;
  allergies: string;
  clinicalNotes: string;
  status: PatientStatus;
  sourceLeadId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ServiceEnrollment {
  id: string;
  enrollmentCode: string;
  patientId: string;
  serviceType: ServiceType;
  legacyTreatmentId: string | null;
  assignedDoctorId: string | null;
  legacyDoctorStaffId: string | null;
  packageFeePaisa: number;
  discountPaisa: number;
  netPackagePaisa: number;
  startDate: string;
  expectedCompletionDate: string;
  paymentDeadlineDate: string;
  originalPaymentDeadlineDate: string;
  paymentDeadlineExtendedAt: string | null;
  paymentDeadlineExtensionReason: string;
  paymentDeadlineExtendedBy: string | null;
  targetSessions: number | null;
  completedSessionsCount: number;
  protocolVersion: 1 | 2;
  status: TreatmentStatus;
  notes: string;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EecpTreatment {
  id: string;
  treatmentCode: string;
  patientId: string;
  packageFeePaisa: number;
  discountPaisa: number;
  netPackagePaisa: number;
  startDate: string;
  expectedCompletionDate: string;
  assignedDoctorId: string | null;
  doctorId?: string | null;
  assignedDoctorName: string | null;
  protocolVersion?: 1 | 2;
  paymentDeadlineDate?: string;
  originalPaymentDeadlineDate?: string;
  serviceEnrollmentId?: string | null;
  status: TreatmentStatus;
  completedSessionsCount: number;
  totalSessionsTarget: 35 | 36;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EecpSession {
  id: string;
  sessionCode: string;
  treatmentId: string;
  patientId: string;
  sessionNumber: number;
  sessionDate: string;
  startTime: string;
  endTime: string;
  machineId: string;
  machineName: string;
  protocolVersion?: 1 | 2;
  expectedDurationMinutes?: number | null;
  preBp: string;
  postBp: string;
  prePulse: number | null;
  postPulse: number | null;
  dsRatio: string;
  operatorId: string | null;
  operatorName: string | null;
  doctorId: string | null;
  doctorRecordId?: string | null;
  doctorName: string | null;
  notes: string;
  status: SessionStatus;
  appointmentId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DetoxSession {
  id: string;
  sessionCode: string;
  enrollmentId: string;
  patientId: string;
  sessionNumber: number;
  sessionDate: string;
  startTime: string;
  endTime: string;
  cabinId: string | null;
  cabinNumber?: string | null;
  doctorId: string | null;
  doctorName?: string | null;
  staffId: string | null;
  staffName?: string | null;
  detoxRegimen: string;
  vitalsNotes: string;
  notes: string;
  status: SessionStatus;
  appointmentId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DietCard {
  id: string;
  cardCode: string;
  enrollmentId: string;
  patientId: string;
  assignedDoctorId: string | null;
  assignedDoctorName?: string | null;
  title: string;
  startDate: string;
  reviewDate: string | null;
  endDate: string | null;
  mealPlan: Record<string, unknown>;
  dietaryRestrictions: string;
  clinicalGoals: string;
  status: TreatmentStatus;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface DietDailyLog {
  id: string;
  dietCardId: string;
  enrollmentId: string;
  patientId: string;
  logDate: string;
  adherenceStatus: DietAdherenceStatus;
  mealsSummary: Record<string, unknown>;
  weightKgTenths: number | null;
  bpReading: string;
  symptomsNotes: string;
  notes: string;
  recordedById: string | null;
  recordedByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface Appointment {
  id: string;
  appointmentCode: string;
  patientId: string;
  patientName: string;
  patientCode: string;
  treatmentId: string | null;
  serviceEnrollmentId?: string | null;
  machineId: string;
  machineName: string;
  cabinId?: string | null;
  cabinNumber?: string | null;
  staffId: string | null;
  staffName: string | null;
  doctorId: string | null;
  doctorRecordId?: string | null;
  doctorName: string | null;
  appointmentDate: string;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  appointmentType:
    | 'EECP Session'
    | 'Detox Session'
    | 'Doctor Consultation'
    | 'Diet Card Follow-up'
    | 'Follow-up';
  serviceType?: AppointmentServiceType | null;
  sessionNumber?: number | null;
  feePolicyApplied?: AppointmentFeePolicy | null;
  consultationFeePaisa?: number;
  feeWaived?: boolean;
  feeWaiverReason?: string;
  status: AppointmentStatus;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface BankProvider {
  id: string;
  bankCode: string;
  bankName: string;
  accountName: string;
  maskedAccountNumber: string;
  accountLast4: string;
  branch: string;
  routingNumber: string;
  accountType: string;
  status: ProviderStatus;
  notes: string;
  createdBy: string;
  createdAt: string;
}

export interface MfsProvider {
  id: string;
  providerCode: string;
  providerName: string;
  accountName: string;
  maskedAccountNumber: string;
  accountLast4: string;
  accountType: string;
  status: ProviderStatus;
  notes: string;
  createdBy: string;
  createdAt: string;
}

export interface ProviderSnapshot {
  providerType: 'Bank' | 'MFS';
  providerId: string;
  providerName: string;
  accountName: string;
  maskedAccountNumber: string;
  branchOrType: string;
}

export interface Payment {
  id: string;
  paymentCode: string;
  receiptNumber: string;
  patientId: string;
  patientCode: string;
  patientName: string;
  treatmentId: string;
  serviceEnrollmentId?: string | null;
  serviceType?: AppointmentServiceType;
  appointmentId?: string | null;
  paymentDatetime: string;
  amountPaisa: number;
  paymentMethod: PaymentMethod;
  providerType: 'Bank' | 'MFS' | null;
  providerId: string | null;
  providerSnapshot: ProviderSnapshot | null;
  externalTrxId: string;
  maskedSenderAccount: string;
  previousBalancePaisa: number;
  remainingBalanceSnapshotPaisa: number;
  receivedById: string;
  receivedByName: string;
  receivedByCode?: string | null;
  referringDoctorName?: string;
  printCount?: number;
  lastPrintedAt?: string | null;
  verificationStatus: PaymentVerificationStatus;
  verifiedById: string | null;
  verifiedByName: string | null;
  verifiedAt: string | null;
  rejectionReason: string;
  remarks: string;
  createdAt: string;
}

export interface InstallmentPlan {
  id: string;
  treatmentId: string;
  serviceEnrollmentId?: string | null;
  patientId: string;
  installmentNumber: number;
  dueDate: string;
  amountPaisa: number;
  isLegacy?: boolean;
  status: InstallmentStatus;
  notes: string;
}

export interface Refund {
  id: string;
  refundCode: string;
  patientId: string;
  patientCode: string;
  patientName: string;
  treatmentId: string;
  serviceEnrollmentId?: string | null;
  serviceType?: AppointmentServiceType;
  appointmentId?: string | null;
  paymentId: string | null;
  refundDate: string;
  amountPaisa: number;
  refundMethod: PaymentMethod;
  reason: string;
  verificationStatus: RefundStatus;
  verifiedById: string | null;
  verifiedByName: string | null;
  verifiedAt: string | null;
  createdById: string;
  createdByName: string;
  createdAt: string;
}

export interface Expense {
  id: string;
  expenseCode: string;
  voucherNumber: string;
  expenseDate: string;
  category: string;
  categoryId?: string | null;
  description: string;
  amountPaisa: number;
  paymentMethod: PaymentMethod;
  cashSource?: ExpenseCashSource;
  paidTo: string;
  payeePhone?: string;
  reference: string;
  recordedById: string;
  recordedByName: string;
  recordedByCode?: string | null;
  printCount?: number;
  lastPrintedAt?: string | null;
  approvedById: string | null;
  approvedByName: string | null;
  approvedAt: string | null;
  status: ExpenseStatus;
  rejectionReason: string;
  notes: string;
  createdAt: string;
}

export interface AuditLog {
  id: string;
  auditCode: string;
  timestamp: string;
  userId: string | null;
  userName: string;
  userRole: string;
  action: string;
  module: string;
  recordType: string;
  recordId: string;
  description: string;
  previousValues: Record<string, unknown> | null;
  newValues: Record<string, unknown> | null;
  success: boolean;
  reason: string;
  ipAddress: string;
}

export interface ClinicSettings {
  clinicName: string;
  address: string;
  phone: string;
  email: string;
  currency: 'BDT';
  currencySymbol: '৳';
  timezone: 'Asia/Dhaka';
  operatingHoursStart: string;
  operatingHoursEnd: string;
  appointmentDurationMinutes: number;
  patientIdPrefix: string;
  receiptPrefix: string;
  defaultPackageFeePaisa: number;
  maxSessionsPerPackage: 35 | 36;
  defaultSessionDurations?: {
    session1: number;
    session2: number;
    session3Plus: number;
  };
  paymentDeadlineDays?: number;
  freeConsultationDays?: number;
  sessionTimeoutMinutes: number;
  enforceDuplicateTrxIdCheck: boolean;
  requireFollowUpReminderAlerts: boolean;
  backupRetentionDays: number;
  environmentMode: 'demo' | 'production';
  logoUrl?: string;
  voucherPrefix?: string;
  receiptHeaderSubtitle?: string;
  receiptFooterText?: string;
  voucherFooterText?: string;
  defaultPrintMode?: DocumentPrintMode;
  receiptSignatureLabel?: string;
  voucherPreparedLabel?: string;
  voucherReceivedLabel?: string;
  voucherApprovedLabel?: string;
}

export interface BackupRecord {
  id: string;
  backupCode: string;
  createdAt: string;
  createdById: string;
  createdByName: string;
  environmentMode: 'demo' | 'production';
  scope: string;
  recordCounts: Record<string, number>;
  checksumSha256: string;
  status: 'Verified' | 'Restored';
  notes: string;
}
