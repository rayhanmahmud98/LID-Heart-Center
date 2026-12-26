import type { ErpDataset, StoredUserRecord } from '../seed/demoData.ts';
import type {
  AccountRecoveryEventRecord,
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
  EmailVerificationOtpRecord,
  Expense,
  ExpenseCategoryRecord,
  InstallmentPlan,
  MfsProvider,
  OtpPurpose,
  PasswordResetTokenRecord,
  Patient,
  Payment,
  Refund,
  Seminar,
  SeminarLeadActivity,
  SeminarRegistration,
  ServiceEnrollment,
  StaffProfile,
} from '../../shared/types.ts';
import type { DocumentSequenceType } from '../../shared/documentNumber.ts';

export interface SessionRecord {
  id: string;
  userId: string;
  tokenHash: string;
  ipAddress: string;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export type RuntimeEnvironment = 'preview' | 'development' | 'production';

export interface StorageStatus {
  mode: 'postgresql' | 'memory-preview';
  postgresConfigured: boolean;
  postgresConnected: boolean;
  runtimeEnvironment: RuntimeEnvironment;
  environmentMode: 'demo' | 'production';
  notice: string;
}

export interface ClinicContext {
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

export interface IClinicRepository {
  getStorageStatus(): Promise<StorageStatus>;
  withTransaction<T>(fn: (tx: IClinicTx) => Promise<T>): Promise<T>;
  createSession(session: SessionRecord): Promise<void>;
  findActiveSessionByTokenHash(
    tokenHash: string,
  ): Promise<{ session: SessionRecord; user: StoredUserRecord } | null>;
  revokeSession(tokenHash: string): Promise<void>;
  revokeUserSessions(userId: string): Promise<void>;
  appendAuditLog(log: AuditLog): Promise<void>;
  exportBackupSnapshot(): Promise<ErpDataset>;
  restoreBackupSnapshot(snapshot: ErpDataset, backupId: string): Promise<void>;
}

export interface IClinicTx {
  getSettings(): Promise<ClinicSettings>;
  updateSettings(next: ClinicSettings): Promise<ClinicSettings>;
  isMainAdminClaimed(): Promise<boolean>;
  setMainAdminClaimed(claimed: boolean): Promise<void>;
  acquireSuperAdminSetupLock(): Promise<void>;

  listUsers(): Promise<StoredUserRecord[]>;
  findUserById(id: string): Promise<StoredUserRecord | null>;
  findUserByEmail(email: string): Promise<StoredUserRecord | null>;
  insertUser(user: StoredUserRecord): Promise<void>;
  updateUser(user: StoredUserRecord): Promise<void>;
  claimInitialMainAdmin(params: {
    id: string;
    email: string;
    name: string | null;
    phone: string | null;
    passwordHash: string;
    lastLogin: string;
  }): Promise<StoredUserRecord | null>;

  listStaff(): Promise<StaffProfile[]>;
  findStaffById(id: string): Promise<StaffProfile | null>;
  insertStaff(staff: StaffProfile): Promise<void>;
  updateStaff(staff: StaffProfile): Promise<void>;

  listCabins(): Promise<Cabin[]>;
  findCabinById(id: string): Promise<Cabin | null>;
  insertCabin(cabin: Cabin): Promise<void>;
  updateCabin(cabin: Cabin): Promise<void>;
  deleteCabin(id: string): Promise<void>;

  listDoctors(): Promise<Doctor[]>;
  findDoctorById(id: string): Promise<Doctor | null>;
  findDoctorByLegacyStaffId(staffId: string): Promise<Doctor | null>;
  insertDoctor(doctor: Doctor): Promise<void>;
  updateDoctor(doctor: Doctor): Promise<void>;
  deleteDoctor(id: string): Promise<void>;

  listExpenseCategories(): Promise<ExpenseCategoryRecord[]>;
  findExpenseCategoryById(id: string): Promise<ExpenseCategoryRecord | null>;
  findExpenseCategoryByName(name: string): Promise<ExpenseCategoryRecord | null>;
  insertExpenseCategory(cat: ExpenseCategoryRecord): Promise<void>;
  updateExpenseCategory(cat: ExpenseCategoryRecord): Promise<void>;
  deleteExpenseCategory(id: string): Promise<void>;

  listMachines(): Promise<EecpMachine[]>;
  findMachineById(id: string): Promise<EecpMachine | null>;
  insertMachine(machine: EecpMachine): Promise<void>;
  updateMachine(machine: EecpMachine): Promise<void>;
  deleteMachine(id: string): Promise<void>;

  listSeminars(): Promise<Seminar[]>;
  findSeminarById(id: string): Promise<Seminar | null>;
  insertSeminar(seminar: Seminar): Promise<void>;
  updateSeminar(seminar: Seminar): Promise<void>;

  listSeminarRegistrations(): Promise<SeminarRegistration[]>;
  findSeminarRegistrationById(id: string): Promise<SeminarRegistration | null>;
  insertSeminarRegistration(reg: SeminarRegistration): Promise<void>;
  updateSeminarRegistration(reg: SeminarRegistration): Promise<void>;

  listLeadActivities(registrationId?: string): Promise<SeminarLeadActivity[]>;
  insertLeadActivity(act: SeminarLeadActivity): Promise<void>;

  acquirePatientPhoneLock(normalizedPhone: string): Promise<void>;
  listPatients(): Promise<Patient[]>;
  findPatientById(id: string): Promise<Patient | null>;
  insertPatient(patient: Patient): Promise<void>;
  updatePatient(patient: Patient): Promise<void>;

  listServiceEnrollments(patientId?: string): Promise<ServiceEnrollment[]>;
  findServiceEnrollmentById(id: string): Promise<ServiceEnrollment | null>;
  insertServiceEnrollment(enrollment: ServiceEnrollment): Promise<void>;
  updateServiceEnrollment(enrollment: ServiceEnrollment): Promise<void>;

  listTreatments(): Promise<EecpTreatment[]>;
  findTreatmentById(id: string): Promise<EecpTreatment | null>;
  insertTreatment(treatment: EecpTreatment): Promise<void>;
  updateTreatment(treatment: EecpTreatment): Promise<void>;

  listSessions(treatmentId?: string): Promise<EecpSession[]>;
  findSessionById(id: string): Promise<EecpSession | null>;
  insertSession(session: EecpSession): Promise<void>;
  updateSession(session: EecpSession): Promise<void>;

  listDetoxSessions(enrollmentId?: string): Promise<DetoxSession[]>;
  findDetoxSessionById(id: string): Promise<DetoxSession | null>;
  insertDetoxSession(session: DetoxSession): Promise<void>;
  updateDetoxSession(session: DetoxSession): Promise<void>;

  listDietCards(patientId?: string): Promise<DietCard[]>;
  findDietCardById(id: string): Promise<DietCard | null>;
  insertDietCard(card: DietCard): Promise<void>;
  updateDietCard(card: DietCard): Promise<void>;

  listDietDailyLogs(dietCardId?: string): Promise<DietDailyLog[]>;
  findDietDailyLogById(id: string): Promise<DietDailyLog | null>;
  insertDietDailyLog(log: DietDailyLog): Promise<void>;
  updateDietDailyLog(log: DietDailyLog): Promise<void>;

  acquireAppointmentDateLock(appointmentDate: string): Promise<void>;
  listAppointments(): Promise<Appointment[]>;
  findAppointmentById(id: string): Promise<Appointment | null>;
  insertAppointment(apt: Appointment): Promise<void>;
  updateAppointment(apt: Appointment): Promise<void>;

  listBankProviders(): Promise<BankProvider[]>;
  findBankProviderById(id: string): Promise<BankProvider | null>;
  insertBankProvider(provider: BankProvider): Promise<void>;
  updateBankProvider(provider: BankProvider): Promise<void>;
  deleteBankProvider(id: string): Promise<void>;

  listMfsProviders(): Promise<MfsProvider[]>;
  findMfsProviderById(id: string): Promise<MfsProvider | null>;
  insertMfsProvider(provider: MfsProvider): Promise<void>;
  updateMfsProvider(provider: MfsProvider): Promise<void>;
  deleteMfsProvider(id: string): Promise<void>;

  listPayments(): Promise<Payment[]>;
  findPaymentById(id: string): Promise<Payment | null>;
  insertPayment(payment: Payment): Promise<void>;
  updatePayment(payment: Payment): Promise<void>;
  recordPaymentPrint(
    id: string,
    printedAtIso: string,
  ): Promise<{ payment: Payment; previousPrintCount: number } | null>;

  listInstallments(treatmentId?: string): Promise<InstallmentPlan[]>;
  findInstallmentById(id: string): Promise<InstallmentPlan | null>;
  insertInstallment(ins: InstallmentPlan): Promise<void>;
  updateInstallment(ins: InstallmentPlan): Promise<void>;

  listRefunds(): Promise<Refund[]>;
  findRefundById(id: string): Promise<Refund | null>;
  insertRefund(refund: Refund): Promise<void>;
  updateRefund(refund: Refund): Promise<void>;

  listExpenses(): Promise<Expense[]>;
  findExpenseById(id: string): Promise<Expense | null>;
  insertExpense(expense: Expense): Promise<void>;
  updateExpense(expense: Expense): Promise<void>;
  recordExpensePrint(
    id: string,
    printedAtIso: string,
  ): Promise<{ expense: Expense; previousPrintCount: number } | null>;

  nextDailyDocumentSerial(
    docType: DocumentSequenceType,
    businessDateYyMmDd: string,
  ): Promise<number>;

  listAuditLogs(limit?: number): Promise<AuditLog[]>;
  insertAuditLog(log: AuditLog): Promise<void>;

  listBackups(): Promise<BackupRecord[]>;
  findBackupById(id: string): Promise<BackupRecord | null>;
  insertBackup(backup: BackupRecord, snapshotData?: ErpDataset): Promise<void>;
  updateBackupStatus(id: string, status: BackupRecord['status']): Promise<void>;

  revokeUserSessions(userId: string): Promise<void>;

  findLatestOtpForEmail(
    email: string,
    purpose: OtpPurpose,
  ): Promise<EmailVerificationOtpRecord | null>;
  invalidateActiveOtps(email: string, purpose: OtpPurpose, nowIso: string): Promise<void>;
  insertEmailOtp(otp: EmailVerificationOtpRecord): Promise<void>;
  updateEmailOtp(otp: EmailVerificationOtpRecord): Promise<void>;

  insertPasswordResetToken(token: PasswordResetTokenRecord): Promise<void>;
  findPasswordResetTokenByHash(tokenHash: string): Promise<PasswordResetTokenRecord | null>;
  markPasswordResetTokenUsed(id: string, usedAtIso: string): Promise<void>;
  invalidateActiveResetTokensForUser(userId: string, usedAtIso: string): Promise<void>;

  insertRecoveryEvent(event: AccountRecoveryEventRecord): Promise<void>;
  listRecoveryEvents(limit?: number): Promise<AccountRecoveryEventRecord[]>;
}
