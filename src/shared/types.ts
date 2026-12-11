export type UserRole =
  | 'MAIN_ADMIN'
  | 'SYSTEM_ADMIN'
  | 'CLINIC_MANAGER'
  | 'RECEPTIONIST'
  | 'ACCOUNTANT'
  | 'DOCTOR'
  | 'EECP_OPERATOR';

export type AccountStatus = 'Active' | 'Inactive' | 'Suspended';
export type EmploymentStatus = 'Active' | 'On Leave' | 'Resigned' | 'Terminated';

export type PermissionKey =
  | 'dashboard.view'
  | 'seminars.view'
  | 'seminars.manage'
  | 'leads.convert'
  | 'patients.view'
  | 'patients.manage'
  | 'patients.archive'
  | 'eecp.view'
  | 'eecp.manage'
  | 'eecp.complete_session'
  | 'eecp.correct_session'
  | 'appointments.view'
  | 'appointments.manage'
  | 'payments.view'
  | 'payments.create'
  | 'payments.verify'
  | 'payments.refund'
  | 'providers.view'
  | 'providers.manage'
  | 'expenses.view'
  | 'expenses.create'
  | 'expenses.approve'
  | 'staff.view'
  | 'staff.manage'
  | 'staff.view_salary'
  | 'users.manage'
  | 'admin.manage_system_admins'
  | 'audit.view'
  | 'reports.view'
  | 'settings.manage'
  | 'backup.manage'
  | 'demo.reset';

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

export type MachineStatus = 'Available' | 'In Use' | 'Maintenance';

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

export interface UserRecord {
  id: string;
  userCode: string;
  name: string;
  email: string;
  phone: string;
  role: UserRole;
  permissions: PermissionKey[];
  isMainAdmin: boolean;
  status: AccountStatus;
  createdAt: string;
  lastLogin: string | null;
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

export interface EecpMachine {
  id: string;
  code: string;
  name: string;
  room: string;
  status: MachineStatus;
  notes: string;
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
  assignedDoctorName: string | null;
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
  assignedDoctorName: string | null;
  status: TreatmentStatus;
  completedSessionsCount: number;
  totalSessionsTarget: 35;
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
  preBp: string;
  postBp: string;
  prePulse: number | null;
  postPulse: number | null;
  dsRatio: string;
  operatorId: string | null;
  operatorName: string | null;
  doctorId: string | null;
  doctorName: string | null;
  notes: string;
  status: SessionStatus;
  appointmentId: string | null;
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
  machineId: string;
  machineName: string;
  staffId: string | null;
  staffName: string | null;
  doctorId: string | null;
  doctorName: string | null;
  appointmentDate: string;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  appointmentType: 'EECP Session' | 'Doctor Consultation' | 'Follow-up';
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
  patientId: string;
  installmentNumber: number;
  dueDate: string;
  amountPaisa: number;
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
  category: ExpenseCategory;
  description: string;
  amountPaisa: number;
  paymentMethod: PaymentMethod;
  paidTo: string;
  reference: string;
  recordedById: string;
  recordedByName: string;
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
  maxSessionsPerPackage: 35;
  sessionTimeoutMinutes: number;
  enforceDuplicateTrxIdCheck: boolean;
  requireFollowUpReminderAlerts: boolean;
  backupRetentionDays: number;
  environmentMode: 'demo' | 'production';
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
