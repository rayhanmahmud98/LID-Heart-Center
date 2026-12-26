import crypto from 'node:crypto';
import { computeSha256 } from '../crypto.ts';
import { isProductionRuntime, resolveRuntimeEnvironment } from '../env.ts';
import {
  buildInitialDataset,
  upcastBackupSnapshot,
  type ErpDataset,
  type StoredUserRecord,
} from '../seed/demoData.ts';
import { calculatePaymentDeadlineDate } from '../../shared/eecpRules.ts';
import type { DocumentSequenceType } from '../../shared/documentNumber.ts';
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
import type { IClinicRepository, IClinicTx, SessionRecord, StorageStatus } from './types.ts';

function clone<T>(obj: T): T {
  return structuredClone(obj);
}

export class MemoryPreviewRepository implements IClinicRepository {
  private data: ErpDataset;
  private sessions: SessionRecord[] = [];
  private emailOtps: EmailVerificationOtpRecord[] = [];
  private resetTokens: PasswordResetTokenRecord[] = [];
  private recoveryEvents: AccountRecoveryEventRecord[] = [];
  private backupSnapshots = new Map<string, ErpDataset>();
  private documentSequences = new Map<string, number>();
  private lockQueue: Promise<void> = Promise.resolve();

  constructor(initial?: ErpDataset) {
    this.data = upcastBackupSnapshot(initial ?? buildInitialDataset());
    if (this.data.backups.length > 0) {
      this.backupSnapshots.set(this.data.backups[0].id, clone(this.data));
    }
  }

  private effectiveEnvMode(): 'demo' | 'production' {
    return isProductionRuntime() ? 'production' : 'demo';
  }

  async getStorageStatus(): Promise<StorageStatus> {
    const runtimeEnvironment = resolveRuntimeEnvironment();
    const notice =
      runtimeEnvironment === 'preview'
        ? 'Google AI Studio preview mode is active. Temporary preview memory storage is used and resets after server restart. No PostgreSQL credentials are required in preview and no production data is exposed.'
        : runtimeEnvironment === 'development'
          ? 'Local development storage is active because PostgreSQL is not configured. Temporary data resets on server restart.'
          : 'Production database unavailable. Contact your system administrator.';
    return {
      mode: 'memory-preview',
      postgresConfigured: false,
      postgresConnected: false,
      runtimeEnvironment,
      environmentMode: this.effectiveEnvMode(),
      notice,
    };
  }

  async withTransaction<T>(fn: (tx: IClinicTx) => Promise<T>): Promise<T> {
    let release!: () => void;
    const prev = this.lockQueue;
    this.lockQueue = new Promise<void>((res) => {
      release = res;
    });
    await prev;

    const snapshot = clone(this.data);
    const seqSnapshot = new Map(this.documentSequences);
    const tx = this.createTx(this.data);
    try {
      const result = await fn(tx);
      return result;
    } catch (err) {
      // Atomic rollback on error
      this.data = snapshot;
      this.documentSequences = seqSnapshot;
      throw err;
    } finally {
      release();
    }
  }

  private createTx(state: ErpDataset): IClinicTx {
    return {
      getSettings: async () => {
        const s = clone(state.settings);
        if (isProductionRuntime()) {
          s.environmentMode = 'production';
        }
        return s;
      },
      updateSettings: async (next) => {
        state.settings = clone(next);
        if (isProductionRuntime()) {
          state.settings.environmentMode = 'production';
        }
        return clone(state.settings);
      },
      isMainAdminClaimed: async () => state.mainAdminClaimed,
      setMainAdminClaimed: async (claimed) => {
        state.mainAdminClaimed = claimed;
      },
      acquireSuperAdminSetupLock: async () => {
        // MemoryPreviewRepository.withTransaction is already strictly serialized via lockQueue.
      },

      listUsers: async () => clone(state.users),
      findUserById: async (id) => clone(state.users.find((u) => u.id === id) ?? null),
      findUserByEmail: async (email) =>
        clone(state.users.find((u) => u.email.toLowerCase() === email.toLowerCase()) ?? null),
      insertUser: async (user) => {
        if (state.users.some((u) => u.email.toLowerCase() === user.email.toLowerCase())) {
          throw new Error('A user with this email already exists.');
        }
        if (user.isMainAdmin) {
          if (user.role !== 'SUPER_ADMIN') {
            throw new Error('Primary Super Admin must hold role SUPER_ADMIN.');
          }
          if (state.users.some((u) => u.isMainAdmin)) {
            throw new Error('Unauthorized creation of additional Primary Super Admin account is blocked.');
          }
        }
        state.users.push(clone({ ...user, permissionVersion: user.permissionVersion ?? 1 }));
      },
      updateUser: async (user) => {
        const idx = state.users.findIndex((u) => u.id === user.id);
        if (idx === -1) throw new Error('User not found.');
        const current = state.users[idx];
        if (
          state.users.some(
            (u) => u.id !== user.id && u.email.toLowerCase() === user.email.toLowerCase(),
          )
        ) {
          throw new Error('An account with this email address already exists.');
        }
        if (current.isMainAdmin) {
          if (user.status !== 'Active' || user.role !== 'SUPER_ADMIN' || !user.isMainAdmin) {
            throw new Error(
              'Primary Super Admin account cannot be deactivated, demoted, or have ownership removed.',
            );
          }
        } else if (user.isMainAdmin) {
          throw new Error('Secondary or non-owner account cannot be promoted to Primary Super Admin.');
        } else if (current.role === 'SUPER_ADMIN') {
          if (user.role !== 'SUPER_ADMIN') {
            throw new Error('Secondary Super Admin cannot be demoted. Deactivate the account instead.');
          }
          if (user.status !== 'Active' && current.status === 'Active') {
            const otherActiveSuper = state.users.filter(
              (u) => u.id !== current.id && u.role === 'SUPER_ADMIN' && u.status === 'Active',
            );
            if (otherActiveSuper.length < 1) {
              throw new Error('Cannot deactivate the last active Super Admin account.');
            }
          }
        }
        state.users[idx] = clone({
          ...user,
          permissionVersion: user.permissionVersion ?? current.permissionVersion ?? 1,
        });
      },
      claimInitialMainAdmin: async ({ id, email, name, phone, passwordHash, lastLogin }) => {
        const idx = state.users.findIndex((u) => u.id === id);
        if (idx === -1) return null;
        const current = state.users[idx];
        if (
          !current.isMainAdmin ||
          current.role !== 'SUPER_ADMIN' ||
          current.status !== 'Active' ||
          Boolean(current.passwordHash)
        ) {
          return null;
        }
        if (
          state.users.some(
            (u) => u.id !== id && u.email.toLowerCase() === email.toLowerCase(),
          )
        ) {
          throw new Error('This email address is already registered to another account.');
        }
        const claimed: StoredUserRecord = {
          ...current,
          email,
          name: name ?? current.name,
          phone: phone ?? current.phone,
          passwordHash,
          mustChangePassword: false,
          lastLogin,
        };
        state.users[idx] = clone(claimed);
        return clone(claimed);
      },

      listStaff: async () => clone(state.staff),
      findStaffById: async (id) => clone(state.staff.find((s) => s.id === id) ?? null),
      insertStaff: async (s) => {
        state.staff.push(clone(s));
      },
      updateStaff: async (s) => {
        const idx = state.staff.findIndex((x) => x.id === s.id);
        if (idx === -1) throw new Error('Staff profile not found.');
        state.staff[idx] = clone(s);
      },

      listCabins: async () => clone(state.cabins),
      findCabinById: async (id) => clone(state.cabins.find((c) => c.id === id) ?? null),
      insertCabin: async (c) => {
        if (
          state.cabins.some(
            (x) => x.cabinNumber.toLowerCase() === c.cabinNumber.toLowerCase(),
          )
        ) {
          throw new Error(`Cabin number "${c.cabinNumber}" already exists.`);
        }
        state.cabins.push(clone(c));
      },
      updateCabin: async (c) => {
        const idx = state.cabins.findIndex((x) => x.id === c.id);
        if (idx === -1) throw new Error('Cabin not found.');
        if (
          state.cabins.some(
            (x) => x.id !== c.id && x.cabinNumber.toLowerCase() === c.cabinNumber.toLowerCase(),
          )
        ) {
          throw new Error(`Cabin number "${c.cabinNumber}" already exists.`);
        }
        state.cabins[idx] = clone(c);
      },
      deleteCabin: async (id) => {
        if (
          state.machines.some((m) => m.cabinId === id) ||
          state.doctors.some((d) => d.defaultCabinId === id) ||
          state.appointments.some((a) => a.cabinId === id) ||
          state.detoxSessions.some((s) => s.cabinId === id)
        ) {
          throw new Error(
            'Cannot delete a cabin that is linked to machines, doctors, appointments, or sessions.',
          );
        }
        const idx = state.cabins.findIndex((x) => x.id === id);
        if (idx === -1) throw new Error('Cabin not found.');
        state.cabins.splice(idx, 1);
      },

      listDoctors: async () => clone(state.doctors),
      findDoctorById: async (id) => clone(state.doctors.find((d) => d.id === id) ?? null),
      findDoctorByLegacyStaffId: async (staffId) =>
        clone(
          state.doctors.find((d) => d.legacyStaffId === staffId || d.staffProfileId === staffId) ??
            null,
        ),
      insertDoctor: async (d) => {
        if (state.doctors.some((x) => x.doctorCode === d.doctorCode)) {
          throw new Error(`Doctor code "${d.doctorCode}" already exists.`);
        }
        state.doctors.push(clone(d));
      },
      updateDoctor: async (d) => {
        const idx = state.doctors.findIndex((x) => x.id === d.id);
        if (idx === -1) throw new Error('Doctor record not found.');
        state.doctors[idx] = clone(d);
      },
      deleteDoctor: async (id) => {
        const doc = state.doctors.find((d) => d.id === id);
        if (!doc) throw new Error('Doctor record not found.');
        if (
          state.patients.some(
            (p) =>
              p.assignedDoctorRecordId === id ||
              (doc.legacyStaffId && p.assignedDoctorId === doc.legacyStaffId),
          ) ||
          state.serviceEnrollments.some((se) => se.assignedDoctorId === id) ||
          state.treatments.some((t) => t.doctorId === id) ||
          state.sessions.some((s) => s.doctorRecordId === id) ||
          state.detoxSessions.some((ds) => ds.doctorId === id) ||
          state.dietCards.some((dc) => dc.assignedDoctorId === id) ||
          state.appointments.some((a) => a.doctorRecordId === id)
        ) {
          throw new Error(
            'Cannot delete doctor because clinical, enrollment, or appointment records reference this doctor.',
          );
        }
        state.doctors = state.doctors.filter((d) => d.id !== id);
      },

      listExpenseCategories: async () => clone(state.expenseCategories),
      findExpenseCategoryById: async (id) =>
        clone(state.expenseCategories.find((c) => c.id === id) ?? null),
      findExpenseCategoryByName: async (name) =>
        clone(
          state.expenseCategories.find(
            (c) => c.name.toLowerCase() === name.trim().toLowerCase(),
          ) ?? null,
        ),
      insertExpenseCategory: async (cat) => {
        if (
          state.expenseCategories.some(
            (c) => c.name.toLowerCase() === cat.name.trim().toLowerCase(),
          )
        ) {
          throw new Error(`Expense category "${cat.name}" already exists.`);
        }
        state.expenseCategories.push(clone(cat));
      },
      updateExpenseCategory: async (cat) => {
        const idx = state.expenseCategories.findIndex((c) => c.id === cat.id);
        if (idx === -1) throw new Error('Expense category not found.');
        state.expenseCategories[idx] = clone(cat);
      },
      deleteExpenseCategory: async (id) => {
        const cat = state.expenseCategories.find((c) => c.id === id);
        if (!cat) throw new Error('Expense category not found.');
        if (
          state.expenses.some(
            (e) => e.categoryId === id || e.category.toLowerCase() === cat.name.toLowerCase(),
          )
        ) {
          throw new Error(
            'Cannot delete expense category because historical expense records reference it.',
          );
        }
        state.expenseCategories = state.expenseCategories.filter((c) => c.id !== id);
      },

      listMachines: async () => clone(state.machines),
      findMachineById: async (id) => clone(state.machines.find((m) => m.id === id) ?? null),
      insertMachine: async (m) => {
        if (state.machines.some((x) => x.code.toLowerCase() === m.code.toLowerCase())) {
          throw new Error(`Machine code "${m.code}" already exists.`);
        }
        state.machines.push(clone(m));
      },
      updateMachine: async (m) => {
        const idx = state.machines.findIndex((x) => x.id === m.id);
        if (idx === -1) throw new Error('Machine not found.');
        if (state.machines.some((x) => x.id !== m.id && x.code.toLowerCase() === m.code.toLowerCase())) {
          throw new Error(`Machine code "${m.code}" already exists.`);
        }
        state.machines[idx] = clone(m);
      },
      deleteMachine: async (id) => {
        if (
          state.sessions.some((s) => s.machineId === id) ||
          state.appointments.some((a) => a.machineId === id)
        ) {
          throw new Error(
            'Cannot delete EECP machine because historical sessions or appointments reference it.',
          );
        }
        const idx = state.machines.findIndex((x) => x.id === id);
        if (idx === -1) throw new Error('Machine not found.');
        state.machines.splice(idx, 1);
      },

      listSeminars: async () => clone(state.seminars),
      findSeminarById: async (id) => clone(state.seminars.find((s) => s.id === id) ?? null),
      insertSeminar: async (s) => {
        state.seminars.unshift(clone(s));
      },
      updateSeminar: async (s) => {
        const idx = state.seminars.findIndex((x) => x.id === s.id);
        if (idx === -1) throw new Error('Seminar not found.');
        state.seminars[idx] = clone(s);
      },

      listSeminarRegistrations: async () => clone(state.seminarRegistrations),
      findSeminarRegistrationById: async (id) =>
        clone(state.seminarRegistrations.find((r) => r.id === id) ?? null),
      insertSeminarRegistration: async (r) => {
        state.seminarRegistrations.unshift(clone(r));
      },
      updateSeminarRegistration: async (r) => {
        const idx = state.seminarRegistrations.findIndex((x) => x.id === r.id);
        if (idx === -1) throw new Error('Seminar registration not found.');
        state.seminarRegistrations[idx] = clone(r);
      },

      listLeadActivities: async (registrationId) =>
        clone(
          registrationId
            ? state.leadActivities.filter((a) => a.registrationId === registrationId)
            : state.leadActivities,
        ),
      insertLeadActivity: async (act) => {
        state.leadActivities.unshift(clone(act));
      },

      acquirePatientPhoneLock: async () => {
        // MemoryPreviewRepository serializes transactions sequentially via lockQueue.
      },
      listPatients: async () => clone(state.patients),
      findPatientById: async (id) => clone(state.patients.find((p) => p.id === id) ?? null),
      insertPatient: async (p) => {
        if (state.patients.some((x) => x.patientCode === p.patientCode)) {
          throw new Error('Duplicate patient code detected.');
        }
        state.patients.unshift(clone(p));
      },
      updatePatient: async (p) => {
        const idx = state.patients.findIndex((x) => x.id === p.id);
        if (idx === -1) throw new Error('Patient not found.');
        state.patients[idx] = clone(p);
      },

      listServiceEnrollments: async (patientId) =>
        clone(
          patientId
            ? state.serviceEnrollments.filter((se) => se.patientId === patientId)
            : state.serviceEnrollments,
        ),
      findServiceEnrollmentById: async (id) =>
        clone(state.serviceEnrollments.find((se) => se.id === id) ?? null),
      insertServiceEnrollment: async (se) => {
        state.serviceEnrollments.unshift(clone(se));
      },
      updateServiceEnrollment: async (se) => {
        const idx = state.serviceEnrollments.findIndex((x) => x.id === se.id);
        if (idx === -1) throw new Error('Service enrollment not found.');
        state.serviceEnrollments[idx] = clone(se);
      },

      listTreatments: async () => clone(state.treatments),
      findTreatmentById: async (id) => clone(state.treatments.find((t) => t.id === id) ?? null),
      insertTreatment: async (t) => {
        const deadline = t.paymentDeadlineDate ?? calculatePaymentDeadlineDate(t.startDate);
        const enriched: EecpTreatment = {
          ...clone(t),
          protocolVersion: t.protocolVersion ?? (t.totalSessionsTarget >= 36 ? 2 : 1),
          paymentDeadlineDate: deadline,
          originalPaymentDeadlineDate: t.originalPaymentDeadlineDate ?? deadline,
          serviceEnrollmentId: t.serviceEnrollmentId ?? t.id,
        };
        state.treatments.unshift(enriched);
        if (!state.serviceEnrollments.some((se) => se.id === enriched.id)) {
          const doc = enriched.assignedDoctorId
            ? state.doctors.find((d) => d.legacyStaffId === enriched.assignedDoctorId)
            : undefined;
          state.serviceEnrollments.unshift({
            id: enriched.id,
            enrollmentCode: enriched.treatmentCode,
            patientId: enriched.patientId,
            serviceType: 'EECP',
            legacyTreatmentId: enriched.id,
            assignedDoctorId: enriched.doctorId ?? doc?.id ?? null,
            legacyDoctorStaffId: enriched.assignedDoctorId,
            packageFeePaisa: enriched.packageFeePaisa,
            discountPaisa: enriched.discountPaisa,
            netPackagePaisa: enriched.netPackagePaisa,
            startDate: enriched.startDate,
            expectedCompletionDate: enriched.expectedCompletionDate,
            paymentDeadlineDate: deadline,
            originalPaymentDeadlineDate: enriched.originalPaymentDeadlineDate ?? deadline,
            paymentDeadlineExtendedAt: null,
            paymentDeadlineExtensionReason: '',
            paymentDeadlineExtendedBy: null,
            targetSessions: enriched.totalSessionsTarget,
            completedSessionsCount: enriched.completedSessionsCount,
            protocolVersion: enriched.protocolVersion ?? 1,
            status: enriched.status,
            notes: 'Synced EECP enrollment',
            completedAt: enriched.completedAt,
            createdAt: enriched.createdAt,
            updatedAt: enriched.updatedAt,
          });
        }
      },
      updateTreatment: async (t) => {
        const idx = state.treatments.findIndex((x) => x.id === t.id);
        if (idx === -1) throw new Error('Treatment not found.');
        state.treatments[idx] = clone(t);
        const seIdx = state.serviceEnrollments.findIndex(
          (se) => se.id === t.id || se.legacyTreatmentId === t.id,
        );
        if (seIdx !== -1) {
          state.serviceEnrollments[seIdx] = {
            ...state.serviceEnrollments[seIdx],
            status: t.status,
            completedSessionsCount: t.completedSessionsCount,
            completedAt: t.completedAt,
            assignedDoctorId: t.doctorId ?? state.serviceEnrollments[seIdx].assignedDoctorId,
            legacyDoctorStaffId: t.assignedDoctorId,
            updatedAt: t.updatedAt,
          };
        }
      },

      listSessions: async (treatmentId) =>
        clone(treatmentId ? state.sessions.filter((s) => s.treatmentId === treatmentId) : state.sessions),
      findSessionById: async (id) => clone(state.sessions.find((s) => s.id === id) ?? null),
      insertSession: async (s) => {
        state.sessions.push(clone(s));
      },
      updateSession: async (s) => {
        const idx = state.sessions.findIndex((x) => x.id === s.id);
        if (idx === -1) throw new Error('Session not found.');
        state.sessions[idx] = clone(s);
      },

      listDetoxSessions: async (enrollmentId) =>
        clone(
          enrollmentId
            ? state.detoxSessions.filter((s) => s.enrollmentId === enrollmentId)
            : state.detoxSessions,
        ),
      findDetoxSessionById: async (id) =>
        clone(state.detoxSessions.find((s) => s.id === id) ?? null),
      insertDetoxSession: async (s) => {
        state.detoxSessions.push(clone(s));
      },
      updateDetoxSession: async (s) => {
        const idx = state.detoxSessions.findIndex((x) => x.id === s.id);
        if (idx === -1) throw new Error('Detox session not found.');
        state.detoxSessions[idx] = clone(s);
      },

      listDietCards: async (patientId) =>
        clone(
          patientId
            ? state.dietCards.filter((c) => c.patientId === patientId)
            : state.dietCards,
        ),
      findDietCardById: async (id) => clone(state.dietCards.find((c) => c.id === id) ?? null),
      insertDietCard: async (card) => {
        state.dietCards.unshift(clone(card));
      },
      updateDietCard: async (card) => {
        const idx = state.dietCards.findIndex((x) => x.id === card.id);
        if (idx === -1) throw new Error('Diet card not found.');
        state.dietCards[idx] = clone(card);
      },

      listDietDailyLogs: async (dietCardId) =>
        clone(
          dietCardId
            ? state.dietDailyLogs.filter((l) => l.dietCardId === dietCardId)
            : state.dietDailyLogs,
        ),
      findDietDailyLogById: async (id) =>
        clone(state.dietDailyLogs.find((l) => l.id === id) ?? null),
      insertDietDailyLog: async (log) => {
        if (
          state.dietDailyLogs.some(
            (l) => l.dietCardId === log.dietCardId && l.logDate === log.logDate,
          )
        ) {
          throw new Error(`Daily log for ${log.logDate} already exists on this diet card.`);
        }
        state.dietDailyLogs.unshift(clone(log));
      },
      updateDietDailyLog: async (log) => {
        const idx = state.dietDailyLogs.findIndex((x) => x.id === log.id);
        if (idx === -1) throw new Error('Diet daily log not found.');
        state.dietDailyLogs[idx] = clone(log);
      },

      acquireAppointmentDateLock: async () => {
        // MemoryPreviewRepository serializes transactions sequentially via lockQueue.
      },
      listAppointments: async () => clone(state.appointments),
      findAppointmentById: async (id) => clone(state.appointments.find((a) => a.id === id) ?? null),
      insertAppointment: async (a) => {
        state.appointments.push(clone(a));
      },
      updateAppointment: async (a) => {
        const idx = state.appointments.findIndex((x) => x.id === a.id);
        if (idx === -1) throw new Error('Appointment not found.');
        state.appointments[idx] = clone(a);
      },

      listBankProviders: async () => clone(state.bankProviders),
      findBankProviderById: async (id) => clone(state.bankProviders.find((b) => b.id === id) ?? null),
      insertBankProvider: async (b) => {
        state.bankProviders.unshift(clone(b));
      },
      updateBankProvider: async (b) => {
        const idx = state.bankProviders.findIndex((x) => x.id === b.id);
        if (idx === -1) throw new Error('Bank provider not found.');
        state.bankProviders[idx] = clone(b);
      },
      deleteBankProvider: async (id) => {
        const idx = state.bankProviders.findIndex((x) => x.id === id);
        if (idx === -1) throw new Error('Bank provider not found.');
        state.bankProviders.splice(idx, 1);
      },

      listMfsProviders: async () => clone(state.mfsProviders),
      findMfsProviderById: async (id) => clone(state.mfsProviders.find((m) => m.id === id) ?? null),
      insertMfsProvider: async (m) => {
        state.mfsProviders.unshift(clone(m));
      },
      updateMfsProvider: async (m) => {
        const idx = state.mfsProviders.findIndex((x) => x.id === m.id);
        if (idx === -1) throw new Error('MFS provider not found.');
        state.mfsProviders[idx] = clone(m);
      },
      deleteMfsProvider: async (id) => {
        const idx = state.mfsProviders.findIndex((x) => x.id === id);
        if (idx === -1) throw new Error('MFS provider not found.');
        state.mfsProviders.splice(idx, 1);
      },

      listPayments: async () => clone(state.payments),
      findPaymentById: async (id) => clone(state.payments.find((p) => p.id === id) ?? null),
      insertPayment: async (p) => {
        if (state.payments.some((x) => x.receiptNumber === p.receiptNumber)) {
          throw new Error('Duplicate receipt number.');
        }
        if (
          p.providerId &&
          p.externalTrxId !== 'N/A — Cash Payment' &&
          state.payments.some(
            (x) =>
              x.providerId === p.providerId &&
              x.providerType === p.providerType &&
              x.externalTrxId.toUpperCase() === p.externalTrxId.toUpperCase(),
          )
        ) {
          throw new Error(
            `Duplicate External TrxID "${p.externalTrxId}" detected for the selected provider.`,
          );
        }
        state.payments.unshift({
          ...clone(p),
          serviceEnrollmentId: p.serviceEnrollmentId ?? (p.treatmentId || null),
          serviceType: p.serviceType ?? 'EECP',
        });
      },
      updatePayment: async (p) => {
        const idx = state.payments.findIndex((x) => x.id === p.id);
        if (idx === -1) throw new Error('Payment not found.');
        state.payments[idx] = clone(p);
      },
      recordPaymentPrint: async (id, printedAtIso) => {
        const idx = state.payments.findIndex((x) => x.id === id);
        if (idx === -1) return null;
        const current = state.payments[idx];
        const previousPrintCount = current.printCount ?? 0;
        const updated: Payment = {
          ...current,
          printCount: previousPrintCount + 1,
          lastPrintedAt: printedAtIso,
        };
        state.payments[idx] = clone(updated);
        return { payment: clone(updated), previousPrintCount };
      },

      listInstallments: async (treatmentId) =>
        clone(
          treatmentId
            ? state.installments.filter(
                (i) => i.treatmentId === treatmentId || i.serviceEnrollmentId === treatmentId,
              )
            : state.installments,
        ),
      findInstallmentById: async (id) =>
        clone(state.installments.find((i) => i.id === id) ?? null),
      insertInstallment: async (ins) => {
        state.installments.push({
          ...clone(ins),
          serviceEnrollmentId: ins.serviceEnrollmentId ?? (ins.treatmentId || null),
        });
      },
      updateInstallment: async (ins) => {
        const idx = state.installments.findIndex((x) => x.id === ins.id);
        if (idx === -1) throw new Error('Installment not found.');
        state.installments[idx] = clone(ins);
      },

      listRefunds: async () => clone(state.refunds),
      findRefundById: async (id) => clone(state.refunds.find((r) => r.id === id) ?? null),
      insertRefund: async (r) => {
        state.refunds.unshift({
          ...clone(r),
          serviceEnrollmentId: r.serviceEnrollmentId ?? (r.treatmentId || null),
          serviceType: r.serviceType ?? 'EECP',
        });
      },
      updateRefund: async (r) => {
        const idx = state.refunds.findIndex((x) => x.id === r.id);
        if (idx === -1) throw new Error('Refund not found.');
        state.refunds[idx] = clone(r);
      },

      listExpenses: async () => clone(state.expenses),
      findExpenseById: async (id) => clone(state.expenses.find((e) => e.id === id) ?? null),
      insertExpense: async (e) => {
        const matchedCat =
          (e.categoryId
            ? state.expenseCategories.find((c) => c.id === e.categoryId)
            : undefined) ??
          state.expenseCategories.find(
            (c) => c.name.toLowerCase() === String(e.category).toLowerCase(),
          );
        state.expenses.unshift({
          ...clone(e),
          categoryId: matchedCat?.id ?? e.categoryId ?? null,
        });
      },
      updateExpense: async (e) => {
        const idx = state.expenses.findIndex((x) => x.id === e.id);
        if (idx === -1) throw new Error('Expense not found.');
        const matchedCat =
          (e.categoryId
            ? state.expenseCategories.find((c) => c.id === e.categoryId)
            : undefined) ??
          state.expenseCategories.find(
            (c) => c.name.toLowerCase() === String(e.category).toLowerCase(),
          );
        state.expenses[idx] = {
          ...clone(e),
          categoryId: matchedCat?.id ?? e.categoryId ?? null,
          cashSource: e.cashSource ?? 'Counter Cash',
          payeePhone: e.payeePhone ?? '',
        };
      },
      recordExpensePrint: async (id, printedAtIso) => {
        const idx = state.expenses.findIndex((x) => x.id === id);
        if (idx === -1) return null;
        const current = state.expenses[idx];
        const previousPrintCount = current.printCount ?? 0;
        const updated: Expense = {
          ...current,
          printCount: previousPrintCount + 1,
          lastPrintedAt: printedAtIso,
        };
        state.expenses[idx] = clone(updated);
        return { expense: clone(updated), previousPrintCount };
      },

      nextDailyDocumentSerial: async (docType: DocumentSequenceType, businessDateYyMmDd: string) => {
        const key = `${docType}:${businessDateYyMmDd}`;
        const next = (this.documentSequences.get(key) ?? 0) + 1;
        this.documentSequences.set(key, next);
        return next;
      },

      listAuditLogs: async (limit) =>
        clone(limit && limit > 0 ? state.auditLogs.slice(0, limit) : state.auditLogs),
      insertAuditLog: async (log) => {
        state.auditLogs.unshift(clone(log));
      },

      listBackups: async () => clone(state.backups),
      findBackupById: async (id) => clone(state.backups.find((b) => b.id === id) ?? null),
      insertBackup: async (backup, snapshotData) => {
        state.backups.unshift(clone(backup));
        if (snapshotData) {
          this.backupSnapshots.set(backup.id, clone(snapshotData));
        }
      },
      updateBackupStatus: async (id, status) => {
        const b = state.backups.find((x) => x.id === id);
        if (b) b.status = status;
      },

      revokeUserSessions: async (userId) => {
        const now = new Date().toISOString();
        for (const s of this.sessions) {
          if (s.userId === userId && !s.revokedAt) {
            s.revokedAt = now;
          }
        }
      },

      findLatestOtpForEmail: async (email: string, purpose: OtpPurpose) => {
        const normalized = email.trim().toLowerCase();
        const matches = this.emailOtps
          .filter((o) => o.email.toLowerCase() === normalized && o.purpose === purpose)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        return matches[0] ? clone(matches[0]) : null;
      },
      invalidateActiveOtps: async (email: string, purpose: OtpPurpose, nowIso: string) => {
        const normalized = email.trim().toLowerCase();
        for (const o of this.emailOtps) {
          if (
            o.email.toLowerCase() === normalized &&
            o.purpose === purpose &&
            !o.consumedAt &&
            !o.invalidatedAt
          ) {
            o.invalidatedAt = nowIso;
          }
        }
      },
      insertEmailOtp: async (otp) => {
        this.emailOtps.push(clone({ ...otp, email: otp.email.trim().toLowerCase() }));
      },
      updateEmailOtp: async (otp) => {
        const idx = this.emailOtps.findIndex((o) => o.id === otp.id);
        if (idx === -1) throw new Error('Verification record not found.');
        this.emailOtps[idx] = clone({ ...otp, email: otp.email.trim().toLowerCase() });
      },

      insertPasswordResetToken: async (token) => {
        this.resetTokens.push(clone(token));
      },
      findPasswordResetTokenByHash: async (tokenHash) => {
        const found = this.resetTokens.find((t) => t.tokenHash === tokenHash);
        return found ? clone(found) : null;
      },
      markPasswordResetTokenUsed: async (id, usedAtIso) => {
        const found = this.resetTokens.find((t) => t.id === id);
        if (found) found.usedAt = usedAtIso;
      },
      invalidateActiveResetTokensForUser: async (userId, usedAtIso) => {
        for (const t of this.resetTokens) {
          if (t.userId === userId && !t.usedAt) {
            t.usedAt = usedAtIso;
          }
        }
      },

      insertRecoveryEvent: async (event) => {
        this.recoveryEvents.unshift(clone({ ...event, email: event.email.trim().toLowerCase() }));
      },
      listRecoveryEvents: async (limit = 200) => clone(this.recoveryEvents.slice(0, limit)),
    };
  }

  async createSession(session: SessionRecord): Promise<void> {
    this.sessions.push(clone(session));
  }

  async findActiveSessionByTokenHash(
    tokenHash: string,
  ): Promise<{ session: SessionRecord; user: StoredUserRecord } | null> {
    const now = Date.now();
    const s = this.sessions.find(
      (x) => x.tokenHash === tokenHash && !x.revokedAt && new Date(x.expiresAt).getTime() > now,
    );
    if (!s) return null;
    const u = this.data.users.find((x) => x.id === s.userId);
    if (!u || u.status !== 'Active') return null;
    return { session: clone(s), user: clone(u) };
  }

  async revokeSession(tokenHash: string): Promise<void> {
    const s = this.sessions.find((x) => x.tokenHash === tokenHash);
    if (s) s.revokedAt = new Date().toISOString();
  }

  async revokeUserSessions(userId: string): Promise<void> {
    const now = new Date().toISOString();
    for (const s of this.sessions) {
      if (s.userId === userId && !s.revokedAt) {
        s.revokedAt = now;
      }
    }
  }

  async appendAuditLog(log: AuditLog): Promise<void> {
    await this.withTransaction(async (tx) => {
      await tx.insertAuditLog(log);
    });
  }

  async exportBackupSnapshot(): Promise<ErpDataset> {
    return clone(this.data);
  }

  async restoreBackupSnapshot(_snapshot: ErpDataset, backupId: string): Promise<void> {
    await this.withTransaction(async () => {
      const backupMeta = this.data.backups.find((b) => b.id === backupId);
      const stored = this.backupSnapshots.get(backupId);
      if (!backupMeta || !stored) {
        throw new Error('Backup snapshot payload not found for the selected backup ID.');
      }
      if (backupMeta.checksumSha256 !== 'demo-initial-checksum-verified') {
        const actualChecksum = computeSha256(stored);
        if (actualChecksum !== backupMeta.checksumSha256) {
          throw new Error('Backup integrity check failed: SHA-256 checksum mismatch.');
        }
      }
      const existingBackups = clone(this.data.backups);
      const existingUsers = clone(this.data.users);
      const existingPrimary = existingUsers.find((u) => u.isMainAdmin) ?? null;
      const restored = upcastBackupSnapshot(stored);
      const snapshotUserIds = new Set(restored.users.map((u) => u.id));

      const mergedUsers = restored.users.map((snapUser) => {
        const current = existingUsers.find((u) => u.id === snapUser.id);
        if (current) {
          const isProtected = current.isMainAdmin || current.role === 'SUPER_ADMIN';
          return {
            ...snapUser,
            isMainAdmin: current.isMainAdmin,
            role: isProtected ? current.role : snapUser.role,
            status: isProtected ? current.status : snapUser.status,
            permissionVersion: Math.max(
              current.permissionVersion ?? 1,
              snapUser.permissionVersion ?? 1,
            ),
          };
        }
        // Prevent snapshot from creating a second Primary owner when one already exists
        if (existingPrimary && snapUser.isMainAdmin) {
          return { ...snapUser, isMainAdmin: false };
        }
        return snapUser;
      });

      // Preserve existing Primary and Secondary Super Admins that are absent from an older backup
      for (const current of existingUsers) {
        if (snapshotUserIds.has(current.id)) continue;
        if (current.isMainAdmin) {
          mergedUsers.push(current);
        } else if (current.role === 'SUPER_ADMIN') {
          const hasOtherActiveSuperAdmin = mergedUsers.some(
            (u) => u.role === 'SUPER_ADMIN' && u.status === 'Active',
          );
          mergedUsers.push(
            current.status === 'Active' && hasOtherActiveSuperAdmin
              ? {
                  ...current,
                  status: 'Inactive',
                  permissionVersion: (current.permissionVersion ?? 1) + 1,
                }
              : current,
          );
        }
      }

      this.data = { ...restored, users: mergedUsers };
      const activeIds = new Set(this.data.users.filter((u) => u.status === 'Active').map((u) => u.id));
      this.sessions = this.sessions.filter((s) => activeIds.has(s.userId));
      this.data.backups = existingBackups.map((b) =>
        b.id === backupId ? { ...b, status: 'Restored' } : b,
      );
    });
  }
}
