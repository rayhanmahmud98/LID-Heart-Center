import crypto from 'node:crypto';
import { computeSha256 } from '../crypto.ts';
import { buildDemoDataset, buildInitialDataset, type ErpDataset, type StoredUserRecord } from '../seed/demoData.ts';
import type {
  Appointment,
  AuditLog,
  BackupRecord,
  BankProvider,
  ClinicSettings,
  EecpMachine,
  EecpSession,
  EecpTreatment,
  Expense,
  InstallmentPlan,
  MfsProvider,
  Patient,
  Payment,
  Refund,
  Seminar,
  SeminarLeadActivity,
  SeminarRegistration,
  StaffProfile,
} from '../../shared/types.ts';
import type { IClinicRepository, IClinicTx, SessionRecord, StorageStatus } from './types.ts';

function clone<T>(obj: T): T {
  return structuredClone(obj);
}

export class MemoryPreviewRepository implements IClinicRepository {
  private data: ErpDataset;
  private sessions: SessionRecord[] = [];
  private backupSnapshots = new Map<string, ErpDataset>();
  private lockQueue: Promise<void> = Promise.resolve();

  constructor(initial?: ErpDataset) {
    this.data = initial ?? buildInitialDataset();
    if (this.data.backups.length > 0) {
      this.backupSnapshots.set(this.data.backups[0].id, clone(this.data));
    }
  }

  private effectiveEnvMode(): 'demo' | 'production' {
    return process.env['ERP_ENV_MODE'] === 'production'
      ? 'production'
      : this.data.settings.environmentMode;
  }

  async getStorageStatus(): Promise<StorageStatus> {
    return {
      mode: 'memory-preview',
      postgresConfigured: false,
      postgresConnected: false,
      environmentMode: this.effectiveEnvMode(),
      notice:
        'Preview Sandbox Mode: PostgreSQL environment variables (DATABASE_URL, PGHOST/PGUSER/..., or SQL_*) are not configured. Running in ephemeral server memory; data resets on server restart.',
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
    const tx = this.createTx(this.data);
    try {
      const result = await fn(tx);
      return result;
    } catch (err) {
      // Atomic rollback on error
      this.data = snapshot;
      throw err;
    } finally {
      release();
    }
  }

  private createTx(state: ErpDataset): IClinicTx {
    return {
      getSettings: async () => {
        const s = clone(state.settings);
        if (process.env['ERP_ENV_MODE'] === 'production') {
          s.environmentMode = 'production';
        }
        return s;
      },
      updateSettings: async (next) => {
        state.settings = clone(next);
        if (process.env['ERP_ENV_MODE'] === 'production') {
          state.settings.environmentMode = 'production';
        }
        return clone(state.settings);
      },
      isMainAdminClaimed: async () => state.mainAdminClaimed,
      setMainAdminClaimed: async (claimed) => {
        state.mainAdminClaimed = claimed;
      },

      listUsers: async () => clone(state.users),
      findUserById: async (id) => clone(state.users.find((u) => u.id === id) ?? null),
      findUserByEmail: async (email) =>
        clone(state.users.find((u) => u.email.toLowerCase() === email.toLowerCase()) ?? null),
      insertUser: async (user) => {
        if (state.users.some((u) => u.email.toLowerCase() === user.email.toLowerCase())) {
          throw new Error('A user with this email already exists.');
        }
        state.users.push(clone(user));
      },
      updateUser: async (user) => {
        const idx = state.users.findIndex((u) => u.id === user.id);
        if (idx === -1) throw new Error('User not found.');
        state.users[idx] = clone(user);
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

      listMachines: async () => clone(state.machines),
      findMachineById: async (id) => clone(state.machines.find((m) => m.id === id) ?? null),
      updateMachine: async (m) => {
        const idx = state.machines.findIndex((x) => x.id === m.id);
        if (idx === -1) throw new Error('Machine not found.');
        state.machines[idx] = clone(m);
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

      listTreatments: async () => clone(state.treatments),
      findTreatmentById: async (id) => clone(state.treatments.find((t) => t.id === id) ?? null),
      insertTreatment: async (t) => {
        state.treatments.unshift(clone(t));
      },
      updateTreatment: async (t) => {
        const idx = state.treatments.findIndex((x) => x.id === t.id);
        if (idx === -1) throw new Error('Treatment not found.');
        state.treatments[idx] = clone(t);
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
        state.payments.unshift(clone(p));
      },
      updatePayment: async (p) => {
        const idx = state.payments.findIndex((x) => x.id === p.id);
        if (idx === -1) throw new Error('Payment not found.');
        state.payments[idx] = clone(p);
      },

      listInstallments: async (treatmentId) =>
        clone(
          treatmentId
            ? state.installments.filter((i) => i.treatmentId === treatmentId)
            : state.installments,
        ),
      findInstallmentById: async (id) =>
        clone(state.installments.find((i) => i.id === id) ?? null),
      insertInstallment: async (ins) => {
        state.installments.push(clone(ins));
      },
      updateInstallment: async (ins) => {
        const idx = state.installments.findIndex((x) => x.id === ins.id);
        if (idx === -1) throw new Error('Installment not found.');
        state.installments[idx] = clone(ins);
      },

      listRefunds: async () => clone(state.refunds),
      findRefundById: async (id) => clone(state.refunds.find((r) => r.id === id) ?? null),
      insertRefund: async (r) => {
        state.refunds.unshift(clone(r));
      },
      updateRefund: async (r) => {
        const idx = state.refunds.findIndex((x) => x.id === r.id);
        if (idx === -1) throw new Error('Refund not found.');
        state.refunds[idx] = clone(r);
      },

      listExpenses: async () => clone(state.expenses),
      findExpenseById: async (id) => clone(state.expenses.find((e) => e.id === id) ?? null),
      insertExpense: async (e) => {
        state.expenses.unshift(clone(e));
      },
      updateExpense: async (e) => {
        const idx = state.expenses.findIndex((x) => x.id === e.id);
        if (idx === -1) throw new Error('Expense not found.');
        state.expenses[idx] = clone(e);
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

  async resetDemoData(actor: { id: string; name: string; role: string; ip: string }): Promise<void> {
    await this.withTransaction(async (tx) => {
      const settings = await tx.getSettings();
      if (settings.environmentMode === 'production') {
        throw new Error('Demo reset is disabled in production mode.');
      }
      this.data = buildDemoDataset();
      this.backupSnapshots.clear();
      if (this.data.backups.length > 0) {
        this.backupSnapshots.set(this.data.backups[0].id, clone(this.data));
      }
      this.data.auditLogs.unshift({
        id: `aud-${crypto.randomUUID().slice(0, 8)}`,
        auditCode: `AUD-${String(this.data.auditLogs.length + 1).padStart(5, '0')}`,
        timestamp: new Date().toISOString(),
        userId: actor.id,
        userName: actor.name,
        userRole: actor.role,
        action: 'DEMO_RESET',
        module: 'Settings',
        recordType: 'System',
        recordId: 'demo_dataset',
        description: 'Reset demo dataset back to initial Chattogram clinic baseline.',
        previousValues: null,
        newValues: { patients: this.data.patients.length },
        success: true,
        reason: 'Authorized demo reset',
        ipAddress: actor.ip,
      });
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
      this.data = clone(stored);
      this.data.backups = existingBackups.map((b) =>
        b.id === backupId ? { ...b, status: 'Restored' } : b,
      );
    });
  }
}
