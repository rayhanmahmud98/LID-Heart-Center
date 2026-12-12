import fs from 'node:fs';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';
import { getPostgresPool } from '../../db/pool.ts';
import { computeSha256 } from '../crypto.ts';
import { buildInitialDataset, type ErpDataset, type StoredUserRecord } from '../seed/demoData.ts';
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

function toIso(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

export class PostgresRepository implements IClinicRepository {
  private pool: Pool;
  private initialized = false;
  private initPromise: Promise<void> | null = null;

  constructor(pool?: Pool) {
    const resolved = pool ?? getPostgresPool();
    if (!resolved) {
      throw new Error('PostgreSQL pool is not configured.');
    }
    this.pool = resolved;
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = (async () => {
      const client = await this.pool.connect();
      let locked = false;
      try {
        await client.query("SELECT pg_advisory_lock(hashtext('lid_erp_init'))");
        locked = true;
        const migrationPath = path.resolve(process.cwd(), 'src/db/migrations/0001_initial_schema.sql');
        if (fs.existsSync(migrationPath)) {
          const sql = fs.readFileSync(migrationPath, 'utf8');
          await client.query(sql);
        }
        const { rows } = await client.query('SELECT COUNT(*)::int AS cnt FROM clinic_settings');
        if (rows[0].cnt === 0) {
          const initial = buildInitialDataset();
          await this.seedDatasetWithClient(client, initial);
        }
        this.initialized = true;
      } finally {
        if (locked) {
          await client.query("SELECT pg_advisory_unlock(hashtext('lid_erp_init'))").catch(() => {});
        }
        client.release();
      }
    })();

    try {
      await this.initPromise;
    } catch (err) {
      this.initPromise = null;
      throw err;
    }
  }

  private async seedDatasetWithClient(client: PoolClient, data: ErpDataset): Promise<void> {
    await client.query('BEGIN');
    try {
      const s = data.settings;
      await client.query(
        `INSERT INTO clinic_settings (
          clinic_name, address, phone, email, currency, currency_symbol, timezone,
          operating_hours_start, operating_hours_end, appointment_duration_minutes,
          patient_id_prefix, receipt_prefix, default_package_fee_paisa,
          max_sessions_per_package, session_timeout_minutes, enforce_duplicate_trx_id_check,
          require_follow_up_reminder_alerts, backup_retention_days, environment_mode
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
        [
          s.clinicName,
          s.address,
          s.phone,
          s.email,
          s.currency,
          s.currencySymbol,
          s.timezone,
          s.operatingHoursStart,
          s.operatingHoursEnd,
          s.appointmentDurationMinutes,
          s.patientIdPrefix,
          s.receiptPrefix,
          s.defaultPackageFeePaisa,
          s.maxSessionsPerPackage,
          s.sessionTimeoutMinutes,
          s.enforceDuplicateTrxIdCheck,
          s.requireFollowUpReminderAlerts,
          s.backupRetentionDays,
          s.environmentMode,
        ],
      );

      for (const u of data.users) {
        await client.query(
          `INSERT INTO users (id, user_code, name, email, phone, password_hash, role, permissions, is_main_admin, status, last_login, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12)`,
          [
            u.id,
            u.userCode,
            u.name,
            u.email,
            u.phone,
            u.passwordHash,
            u.role,
            JSON.stringify(u.permissions),
            u.isMainAdmin,
            u.status,
            u.lastLogin,
            u.createdAt,
          ],
        );
      }

      for (const st of data.staff) {
        await client.query(
          `INSERT INTO staff_profiles (id, staff_code, user_id, name, phone, email, department, designation, joining_date, employment_status, salary_paisa, notes, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [
            st.id,
            st.staffCode,
            st.userId,
            st.name,
            st.phone,
            st.email,
            st.department,
            st.designation,
            st.joiningDate,
            st.employmentStatus,
            st.salaryPaisa ?? 0,
            st.notes,
            st.createdAt,
          ],
        );
      }

      for (const m of data.machines) {
        await client.query(
          `INSERT INTO eecp_machines (id, code, name, room, status, notes) VALUES ($1,$2,$3,$4,$5,$6)`,
          [m.id, m.code, m.name, m.room, m.status, m.notes],
        );
      }

      for (const sem of data.seminars) {
        await client.query(
          `INSERT INTO seminars (id, seminar_code, title, date, time, venue, speaker, organizer, status, description, created_by, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [
            sem.id,
            sem.seminarCode,
            sem.title,
            sem.date,
            sem.time,
            sem.venue,
            sem.speaker,
            sem.organizer,
            sem.status,
            sem.description,
            sem.createdBy,
            sem.createdAt,
          ],
        );
      }

      for (const p of data.patients) {
        await client.query(
          `INSERT INTO patients (id, patient_code, full_name, phone, date_of_birth, age, gender, address, area_thana, emergency_contact, registration_date, registration_source, referral_source, assigned_doctor_id, medical_history, existing_conditions, current_medications, allergies, clinical_notes, status, source_lead_id, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)`,
          [
            p.id,
            p.patientCode,
            p.fullName,
            p.phone,
            p.dateOfBirth,
            p.age,
            p.gender,
            p.address,
            p.areaThana,
            p.emergencyContact,
            p.registrationDate,
            p.registrationSource,
            p.referralSource,
            p.assignedDoctorId,
            p.medicalHistory,
            p.existingConditions,
            p.currentMedications,
            p.allergies,
            p.clinicalNotes,
            p.status,
            p.sourceLeadId,
            p.createdAt,
            p.updatedAt,
          ],
        );
      }

      for (const r of data.seminarRegistrations) {
        await client.query(
          `INSERT INTO seminar_registrations (id, registration_code, seminar_id, full_name, phone, age, gender, area_thana, reported_heart_condition, attendance_status, registration_source, lead_status, follow_up_date, follow_up_notes, assigned_staff_id, converted_patient_id, converted_at, converted_by, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
          [
            r.id,
            r.registrationCode,
            r.seminarId,
            r.fullName,
            r.phone,
            r.age,
            r.gender,
            r.areaThana,
            r.reportedHeartCondition,
            r.attendanceStatus,
            r.registrationSource,
            r.leadStatus,
            r.followUpDate,
            r.followUpNotes,
            r.assignedStaffId,
            r.convertedPatientId,
            r.convertedAt,
            r.convertedBy,
            r.createdAt,
          ],
        );
      }

      for (const act of data.leadActivities) {
        await client.query(
          `INSERT INTO seminar_lead_activities (id, registration_id, action, notes, staff_id, staff_name, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [act.id, act.registrationId, act.action, act.notes, act.staffId, act.staffName, act.createdAt],
        );
      }

      for (const t of data.treatments) {
        await client.query(
          `INSERT INTO eecp_treatments (id, treatment_code, patient_id, package_fee_paisa, discount_paisa, net_package_paisa, start_date, expected_completion_date, assigned_doctor_id, status, completed_sessions_count, total_sessions_target, completed_at, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            t.id,
            t.treatmentCode,
            t.patientId,
            t.packageFeePaisa,
            t.discountPaisa,
            t.netPackagePaisa,
            t.startDate,
            t.expectedCompletionDate,
            t.assignedDoctorId,
            t.status,
            t.completedSessionsCount,
            t.totalSessionsTarget,
            t.completedAt,
            t.createdAt,
            t.updatedAt,
          ],
        );
      }

      for (const ses of data.sessions) {
        await client.query(
          `INSERT INTO eecp_sessions (id, session_code, treatment_id, patient_id, session_number, session_date, start_time, end_time, machine_id, pre_bp, post_bp, pre_pulse, post_pulse, ds_ratio, operator_id, doctor_id, notes, status, appointment_id, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
          [
            ses.id,
            ses.sessionCode,
            ses.treatmentId,
            ses.patientId,
            ses.sessionNumber,
            ses.sessionDate,
            ses.startTime,
            ses.endTime,
            ses.machineId,
            ses.preBp,
            ses.postBp,
            ses.prePulse,
            ses.postPulse,
            ses.dsRatio,
            ses.operatorId,
            ses.doctorId,
            ses.notes,
            ses.status,
            ses.appointmentId,
            ses.createdAt,
            ses.updatedAt,
          ],
        );
      }

      for (const a of data.appointments) {
        await client.query(
          `INSERT INTO appointments (id, appointment_code, patient_id, treatment_id, machine_id, staff_id, doctor_id, appointment_date, start_time, end_time, duration_minutes, appointment_type, status, notes, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [
            a.id,
            a.appointmentCode,
            a.patientId,
            a.treatmentId,
            a.machineId,
            a.staffId,
            a.doctorId,
            a.appointmentDate,
            a.startTime,
            a.endTime,
            a.durationMinutes,
            a.appointmentType,
            a.status,
            a.notes,
            a.createdAt,
            a.updatedAt,
          ],
        );
      }

      for (const b of data.bankProviders) {
        await client.query(
          `INSERT INTO bank_providers (id, bank_code, bank_name, account_name, masked_account_number, account_last4, branch, routing_number, account_type, status, notes, created_by, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [
            b.id,
            b.bankCode,
            b.bankName,
            b.accountName,
            b.maskedAccountNumber,
            b.accountLast4,
            b.branch,
            b.routingNumber,
            b.accountType,
            b.status,
            b.notes,
            b.createdBy,
            b.createdAt,
          ],
        );
      }

      for (const m of data.mfsProviders) {
        await client.query(
          `INSERT INTO mfs_providers (id, provider_code, provider_name, account_name, masked_account_number, account_last4, account_type, status, notes, created_by, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            m.id,
            m.providerCode,
            m.providerName,
            m.accountName,
            m.maskedAccountNumber,
            m.accountLast4,
            m.accountType,
            m.status,
            m.notes,
            m.createdBy,
            m.createdAt,
          ],
        );
      }

      for (const pay of data.payments) {
        await client.query(
          `INSERT INTO payments (id, payment_code, receipt_number, patient_id, treatment_id, payment_datetime, amount_paisa, payment_method, provider_type, provider_id, provider_snapshot, external_trx_id, masked_sender_account, previous_balance_paisa, remaining_balance_snapshot_paisa, received_by_id, received_by_name, verification_status, verified_by_id, verified_by_name, verified_at, rejection_reason, remarks, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)`,
          [
            pay.id,
            pay.paymentCode,
            pay.receiptNumber,
            pay.patientId,
            pay.treatmentId,
            pay.paymentDatetime,
            pay.amountPaisa,
            pay.paymentMethod,
            pay.providerType,
            pay.providerId,
            pay.providerSnapshot ? JSON.stringify(pay.providerSnapshot) : null,
            pay.externalTrxId,
            pay.maskedSenderAccount,
            pay.previousBalancePaisa,
            pay.remainingBalanceSnapshotPaisa,
            pay.receivedById,
            pay.receivedByName,
            pay.verificationStatus,
            pay.verifiedById,
            pay.verifiedByName,
            pay.verifiedAt,
            pay.rejectionReason,
            pay.remarks,
            pay.createdAt,
          ],
        );
      }

      for (const ins of data.installments) {
        await client.query(
          `INSERT INTO installment_plans (id, treatment_id, patient_id, installment_number, due_date, amount_paisa, status, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [ins.id, ins.treatmentId, ins.patientId, ins.installmentNumber, ins.dueDate, ins.amountPaisa, ins.status, ins.notes],
        );
      }

      for (const ref of data.refunds) {
        await client.query(
          `INSERT INTO refunds (id, refund_code, patient_id, treatment_id, payment_id, refund_date, amount_paisa, refund_method, reason, verification_status, verified_by_id, verified_by_name, verified_at, created_by_id, created_by_name, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [
            ref.id,
            ref.refundCode,
            ref.patientId,
            ref.treatmentId,
            ref.paymentId,
            ref.refundDate,
            ref.amountPaisa,
            ref.refundMethod,
            ref.reason,
            ref.verificationStatus,
            ref.verifiedById,
            ref.verifiedByName,
            ref.verifiedAt,
            ref.createdById,
            ref.createdByName,
            ref.createdAt,
          ],
        );
      }

      for (const exp of data.expenses) {
        await client.query(
          `INSERT INTO expenses (id, expense_code, voucher_number, expense_date, category, description, amount_paisa, payment_method, paid_to, reference, recorded_by_id, recorded_by_name, approved_by_id, approved_by_name, approved_at, status, rejection_reason, notes, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
          [
            exp.id,
            exp.expenseCode,
            exp.voucherNumber,
            exp.expenseDate,
            exp.category,
            exp.description,
            exp.amountPaisa,
            exp.paymentMethod,
            exp.paidTo,
            exp.reference,
            exp.recordedById,
            exp.recordedByName,
            exp.approvedById,
            exp.approvedByName,
            exp.approvedAt,
            exp.status,
            exp.rejectionReason,
            exp.notes,
            exp.createdAt,
          ],
        );
      }

      for (const aud of data.auditLogs) {
        await client.query(
          `INSERT INTO audit_logs (id, audit_code, timestamp, user_id, user_name, user_role, action, module, record_type, record_id, description, previous_values, new_values, success, reason, ip_address)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14,$15,$16)`,
          [
            aud.id,
            aud.auditCode,
            aud.timestamp,
            aud.userId,
            aud.userName,
            aud.userRole,
            aud.action,
            aud.module,
            aud.recordType,
            aud.recordId,
            aud.description,
            aud.previousValues ? JSON.stringify(aud.previousValues) : null,
            aud.newValues ? JSON.stringify(aud.newValues) : null,
            aud.success,
            aud.reason,
            aud.ipAddress,
          ],
        );
      }

      for (const bkp of data.backups) {
        await client.query(
          `INSERT INTO backups (id, backup_code, created_at, created_by_id, created_by_name, environment_mode, scope, record_counts, checksum_sha256, status, notes, snapshot_data)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12::jsonb)`,
          [
            bkp.id,
            bkp.backupCode,
            bkp.createdAt,
            bkp.createdById,
            bkp.createdByName,
            bkp.environmentMode,
            bkp.scope,
            JSON.stringify(bkp.recordCounts),
            bkp.checksumSha256,
            bkp.status,
            bkp.notes,
            JSON.stringify(data),
          ],
        );
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
  }

  async getStorageStatus(): Promise<StorageStatus> {
    try {
      await this.ensureInitialized();
      const res = await this.pool.query('SELECT environment_mode FROM clinic_settings LIMIT 1');
      const envMode =
        process.env['ERP_ENV_MODE'] === 'production' || res.rows[0]?.environment_mode === 'production'
          ? 'production'
          : 'demo';
      return {
        mode: 'postgresql',
        postgresConfigured: true,
        postgresConnected: true,
        environmentMode: envMode,
        notice: 'Connected to PostgreSQL.',
      };
    } catch {
      return {
        mode: 'postgresql',
        postgresConfigured: true,
        postgresConnected: false,
        environmentMode: 'production',
        notice: 'PostgreSQL is configured but currently unreachable.',
      };
    }
  }

  async withTransaction<T>(fn: (tx: IClinicTx) => Promise<T>): Promise<T> {
    await this.ensureInitialized();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const tx = this.createTx(client);
      const result = await fn(tx);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  private mapUser(r: Record<string, unknown>): StoredUserRecord {
    return {
      id: String(r.id),
      userCode: String(r.user_code),
      name: String(r.name),
      email: String(r.email),
      phone: String(r.phone),
      passwordHash: String(r.password_hash),
      role: r.role as StoredUserRecord['role'],
      permissions: (r.permissions as StoredUserRecord['permissions']) ?? [],
      isMainAdmin: Boolean(r.is_main_admin),
      status: r.status as StoredUserRecord['status'],
      createdAt: toIso(r.created_at),
      lastLogin: r.last_login ? toIso(r.last_login) : null,
    };
  }

  private createTx(client: PoolClient): IClinicTx {
    return {
      getSettings: async (): Promise<ClinicSettings> => {
        const { rows } = await client.query('SELECT * FROM clinic_settings LIMIT 1');
        const r = rows[0];
        return {
          clinicName: r.clinic_name,
          address: r.address,
          phone: r.phone,
          email: r.email,
          currency: 'BDT',
          currencySymbol: '৳',
          timezone: 'Asia/Dhaka',
          operatingHoursStart: r.operating_hours_start,
          operatingHoursEnd: r.operating_hours_end,
          appointmentDurationMinutes: r.appointment_duration_minutes,
          patientIdPrefix: r.patient_id_prefix,
          receiptPrefix: r.receipt_prefix,
          defaultPackageFeePaisa: r.default_package_fee_paisa,
          maxSessionsPerPackage: 35,
          sessionTimeoutMinutes: r.session_timeout_minutes,
          enforceDuplicateTrxIdCheck: r.enforce_duplicate_trx_id_check,
          requireFollowUpReminderAlerts: r.require_follow_up_reminder_alerts,
          backupRetentionDays: r.backup_retention_days,
          environmentMode:
            process.env['ERP_ENV_MODE'] === 'production' ? 'production' : r.environment_mode,
        };
      },
      updateSettings: async (next) => {
        const enforcedMode =
          process.env['ERP_ENV_MODE'] === 'production' ? 'production' : next.environmentMode;
        await client.query(
          `UPDATE clinic_settings SET
            clinic_name=$1, address=$2, phone=$3, email=$4, operating_hours_start=$5,
            operating_hours_end=$6, appointment_duration_minutes=$7, patient_id_prefix=$8,
            receipt_prefix=$9, default_package_fee_paisa=$10, session_timeout_minutes=$11,
            enforce_duplicate_trx_id_check=$12, require_follow_up_reminder_alerts=$13,
            backup_retention_days=$14, environment_mode=$15, updated_at=NOW()
            WHERE id = (SELECT id FROM clinic_settings ORDER BY id ASC LIMIT 1)`,
          [
            next.clinicName,
            next.address,
            next.phone,
            next.email,
            next.operatingHoursStart,
            next.operatingHoursEnd,
            next.appointmentDurationMinutes,
            next.patientIdPrefix,
            next.receiptPrefix,
            next.defaultPackageFeePaisa,
            next.sessionTimeoutMinutes,
            next.enforceDuplicateTrxIdCheck,
            next.requireFollowUpReminderAlerts,
            next.backupRetentionDays,
            enforcedMode,
          ],
        );
        return { ...next, environmentMode: enforcedMode };
      },
      isMainAdminClaimed: async () => {
        const { rows } = await client.query(
          "SELECT password_hash FROM users WHERE is_main_admin = TRUE LIMIT 1",
        );
        return Boolean(rows[0]?.password_hash);
      },
      setMainAdminClaimed: async () => {
        // Reflected automatically by password_hash presence in users table
      },

      listUsers: async () => {
        const { rows } = await client.query('SELECT * FROM users ORDER BY created_at ASC');
        return rows.map((r) => this.mapUser(r));
      },
      findUserById: async (id) => {
        const { rows } = await client.query('SELECT * FROM users WHERE id = $1 FOR UPDATE', [id]);
        return rows[0] ? this.mapUser(rows[0]) : null;
      },
      findUserByEmail: async (email) => {
        const { rows } = await client.query('SELECT * FROM users WHERE LOWER(email) = LOWER($1)', [
          email,
        ]);
        return rows[0] ? this.mapUser(rows[0]) : null;
      },
      insertUser: async (u) => {
        await client.query(
          `INSERT INTO users (id, user_code, name, email, phone, password_hash, role, permissions, is_main_admin, status, last_login, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12)`,
          [
            u.id,
            u.userCode,
            u.name,
            u.email,
            u.phone,
            u.passwordHash,
            u.role,
            JSON.stringify(u.permissions),
            u.isMainAdmin,
            u.status,
            u.lastLogin,
            u.createdAt,
          ],
        );
      },
      updateUser: async (u) => {
        await client.query(
          `UPDATE users SET name=$2, email=$3, phone=$4, password_hash=$5, role=$6, permissions=$7::jsonb, status=$8, last_login=$9, updated_at=NOW() WHERE id=$1`,
          [
            u.id,
            u.name,
            u.email,
            u.phone,
            u.passwordHash,
            u.role,
            JSON.stringify(u.permissions),
            u.status,
            u.lastLogin,
          ],
        );
      },

      listStaff: async () => {
        const { rows } = await client.query('SELECT * FROM staff_profiles ORDER BY staff_code ASC');
        return rows.map((r) => ({
          id: r.id,
          staffCode: r.staff_code,
          userId: r.user_id,
          name: r.name,
          phone: r.phone,
          email: r.email,
          department: r.department,
          designation: r.designation,
          joiningDate: r.joining_date,
          employmentStatus: r.employment_status,
          salaryPaisa: r.salary_paisa,
          notes: r.notes,
          createdAt: toIso(r.created_at),
        }));
      },
      findStaffById: async (id) => {
        const { rows } = await client.query('SELECT * FROM staff_profiles WHERE id=$1', [id]);
        if (!rows[0]) return null;
        const r = rows[0];
        return {
          id: r.id,
          staffCode: r.staff_code,
          userId: r.user_id,
          name: r.name,
          phone: r.phone,
          email: r.email,
          department: r.department,
          designation: r.designation,
          joiningDate: r.joining_date,
          employmentStatus: r.employment_status,
          salaryPaisa: r.salary_paisa,
          notes: r.notes,
          createdAt: toIso(r.created_at),
        };
      },
      insertStaff: async (s) => {
        await client.query(
          `INSERT INTO staff_profiles (id, staff_code, user_id, name, phone, email, department, designation, joining_date, employment_status, salary_paisa, notes, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [
            s.id,
            s.staffCode,
            s.userId,
            s.name,
            s.phone,
            s.email,
            s.department,
            s.designation,
            s.joiningDate,
            s.employmentStatus,
            s.salaryPaisa ?? 0,
            s.notes,
            s.createdAt,
          ],
        );
      },
      updateStaff: async (s) => {
        await client.query(
          `UPDATE staff_profiles SET name=$2, phone=$3, email=$4, department=$5, designation=$6, joining_date=$7, employment_status=$8, salary_paisa=$9, notes=$10, user_id=$11 WHERE id=$1`,
          [
            s.id,
            s.name,
            s.phone,
            s.email,
            s.department,
            s.designation,
            s.joiningDate,
            s.employmentStatus,
            s.salaryPaisa ?? 0,
            s.notes,
            s.userId,
          ],
        );
      },

      listMachines: async () => {
        const { rows } = await client.query('SELECT * FROM eecp_machines ORDER BY code ASC');
        return rows;
      },
      findMachineById: async (id) => {
        const { rows } = await client.query('SELECT * FROM eecp_machines WHERE id=$1 FOR UPDATE', [id]);
        return rows[0] ?? null;
      },
      updateMachine: async (m) => {
        await client.query(
          'UPDATE eecp_machines SET name=$2, room=$3, status=$4, notes=$5 WHERE id=$1',
          [m.id, m.name, m.room, m.status, m.notes],
        );
      },

      listSeminars: async () => {
        const { rows } = await client.query('SELECT * FROM seminars ORDER BY date DESC');
        return rows.map((r) => ({
          id: r.id,
          seminarCode: r.seminar_code,
          title: r.title,
          date: r.date,
          time: r.time,
          venue: r.venue,
          speaker: r.speaker,
          organizer: r.organizer,
          status: r.status,
          description: r.description,
          createdBy: r.created_by,
          createdAt: toIso(r.created_at),
        }));
      },
      findSeminarById: async (id) => {
        const { rows } = await client.query('SELECT * FROM seminars WHERE id=$1', [id]);
        if (!rows[0]) return null;
        const r = rows[0];
        return {
          id: r.id,
          seminarCode: r.seminar_code,
          title: r.title,
          date: r.date,
          time: r.time,
          venue: r.venue,
          speaker: r.speaker,
          organizer: r.organizer,
          status: r.status,
          description: r.description,
          createdBy: r.created_by,
          createdAt: toIso(r.created_at),
        };
      },
      insertSeminar: async (sem) => {
        await client.query(
          `INSERT INTO seminars (id, seminar_code, title, date, time, venue, speaker, organizer, status, description, created_by, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [
            sem.id,
            sem.seminarCode,
            sem.title,
            sem.date,
            sem.time,
            sem.venue,
            sem.speaker,
            sem.organizer,
            sem.status,
            sem.description,
            sem.createdBy,
            sem.createdAt,
          ],
        );
      },
      updateSeminar: async (sem) => {
        await client.query(
          `UPDATE seminars SET title=$2, date=$3, time=$4, venue=$5, speaker=$6, organizer=$7, status=$8, description=$9 WHERE id=$1`,
          [sem.id, sem.title, sem.date, sem.time, sem.venue, sem.speaker, sem.organizer, sem.status, sem.description],
        );
      },

      listSeminarRegistrations: async () => {
        const { rows } = await client.query(
          `SELECT sr.*, st.name AS assigned_staff_name
           FROM seminar_registrations sr
           LEFT JOIN staff_profiles st ON st.id = sr.assigned_staff_id
           ORDER BY sr.created_at DESC`,
        );
        return rows.map((r) => ({
          id: r.id,
          registrationCode: r.registration_code,
          seminarId: r.seminar_id,
          fullName: r.full_name,
          phone: r.phone,
          age: r.age,
          gender: r.gender,
          areaThana: r.area_thana,
          reportedHeartCondition: r.reported_heart_condition,
          attendanceStatus: r.attendance_status,
          registrationSource: r.registration_source,
          leadStatus: r.lead_status,
          followUpDate: r.follow_up_date,
          followUpNotes: r.follow_up_notes,
          assignedStaffId: r.assigned_staff_id,
          assignedStaffName: r.assigned_staff_name ?? null,
          convertedPatientId: r.converted_patient_id,
          convertedAt: r.converted_at ? toIso(r.converted_at) : null,
          convertedBy: r.converted_by,
          createdAt: toIso(r.created_at),
        }));
      },
      findSeminarRegistrationById: async (id) => {
        const { rows } = await client.query(
          `SELECT sr.*, st.name AS assigned_staff_name
           FROM seminar_registrations sr
           LEFT JOIN staff_profiles st ON st.id = sr.assigned_staff_id
           WHERE sr.id=$1 FOR UPDATE OF sr`,
          [id],
        );
        if (!rows[0]) return null;
        const r = rows[0];
        return {
          id: r.id,
          registrationCode: r.registration_code,
          seminarId: r.seminar_id,
          fullName: r.full_name,
          phone: r.phone,
          age: r.age,
          gender: r.gender,
          areaThana: r.area_thana,
          reportedHeartCondition: r.reported_heart_condition,
          attendanceStatus: r.attendance_status,
          registrationSource: r.registration_source,
          leadStatus: r.lead_status,
          followUpDate: r.follow_up_date,
          followUpNotes: r.follow_up_notes,
          assignedStaffId: r.assigned_staff_id,
          assignedStaffName: r.assigned_staff_name ?? null,
          convertedPatientId: r.converted_patient_id,
          convertedAt: r.converted_at ? toIso(r.converted_at) : null,
          convertedBy: r.converted_by,
          createdAt: toIso(r.created_at),
        };
      },
      insertSeminarRegistration: async (r) => {
        await client.query(
          `INSERT INTO seminar_registrations (id, registration_code, seminar_id, full_name, phone, age, gender, area_thana, reported_heart_condition, attendance_status, registration_source, lead_status, follow_up_date, follow_up_notes, assigned_staff_id, converted_patient_id, converted_at, converted_by, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
          [
            r.id,
            r.registrationCode,
            r.seminarId,
            r.fullName,
            r.phone,
            r.age,
            r.gender,
            r.areaThana,
            r.reportedHeartCondition,
            r.attendanceStatus,
            r.registrationSource,
            r.leadStatus,
            r.followUpDate,
            r.followUpNotes,
            r.assignedStaffId,
            r.convertedPatientId,
            r.convertedAt,
            r.convertedBy,
            r.createdAt,
          ],
        );
      },
      updateSeminarRegistration: async (r) => {
        await client.query(
          `UPDATE seminar_registrations SET full_name=$2, phone=$3, age=$4, gender=$5, area_thana=$6, reported_heart_condition=$7, attendance_status=$8, lead_status=$9, follow_up_date=$10, follow_up_notes=$11, assigned_staff_id=$12, converted_patient_id=$13, converted_at=$14, converted_by=$15 WHERE id=$1`,
          [
            r.id,
            r.fullName,
            r.phone,
            r.age,
            r.gender,
            r.areaThana,
            r.reportedHeartCondition,
            r.attendanceStatus,
            r.leadStatus,
            r.followUpDate,
            r.followUpNotes,
            r.assignedStaffId,
            r.convertedPatientId,
            r.convertedAt,
            r.convertedBy,
          ],
        );
      },

      listLeadActivities: async (registrationId) => {
        const { rows } = registrationId
          ? await client.query(
              'SELECT * FROM seminar_lead_activities WHERE registration_id=$1 ORDER BY created_at DESC',
              [registrationId],
            )
          : await client.query('SELECT * FROM seminar_lead_activities ORDER BY created_at DESC');
        return rows.map((r) => ({
          id: r.id,
          registrationId: r.registration_id,
          action: r.action,
          notes: r.notes,
          staffId: r.staff_id,
          staffName: r.staff_name,
          createdAt: toIso(r.created_at),
        }));
      },
      insertLeadActivity: async (act) => {
        await client.query(
          `INSERT INTO seminar_lead_activities (id, registration_id, action, notes, staff_id, staff_name, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [act.id, act.registrationId, act.action, act.notes, act.staffId, act.staffName, act.createdAt],
        );
      },

      acquirePatientPhoneLock: async (normalizedPhone) => {
        await client.query("SELECT pg_advisory_xact_lock(hashtext('patient_phone:' || $1))", [
          normalizedPhone,
        ]);
      },
      listPatients: async () => {
        const { rows } = await client.query(
          `SELECT p.*, st.name AS assigned_doctor_name
           FROM patients p
           LEFT JOIN staff_profiles st ON st.id = p.assigned_doctor_id
           ORDER BY p.created_at DESC`,
        );
        return rows.map((r) => ({
          id: r.id,
          patientCode: r.patient_code,
          fullName: r.full_name,
          phone: r.phone,
          dateOfBirth: r.date_of_birth,
          age: r.age,
          gender: r.gender,
          address: r.address,
          areaThana: r.area_thana,
          emergencyContact: r.emergency_contact,
          registrationDate: r.registration_date,
          registrationSource: r.registration_source,
          referralSource: r.referral_source,
          assignedDoctorId: r.assigned_doctor_id,
          assignedDoctorName: r.assigned_doctor_name ?? null,
          medicalHistory: r.medical_history,
          existingConditions: r.existing_conditions,
          currentMedications: r.current_medications,
          allergies: r.allergies,
          clinicalNotes: r.clinical_notes,
          status: r.status,
          sourceLeadId: r.source_lead_id,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        }));
      },
      findPatientById: async (id) => {
        const { rows } = await client.query(
          `SELECT p.*, st.name AS assigned_doctor_name
           FROM patients p
           LEFT JOIN staff_profiles st ON st.id = p.assigned_doctor_id
           WHERE p.id=$1`,
          [id],
        );
        if (!rows[0]) return null;
        const r = rows[0];
        return {
          id: r.id,
          patientCode: r.patient_code,
          fullName: r.full_name,
          phone: r.phone,
          dateOfBirth: r.date_of_birth,
          age: r.age,
          gender: r.gender,
          address: r.address,
          areaThana: r.area_thana,
          emergencyContact: r.emergency_contact,
          registrationDate: r.registration_date,
          registrationSource: r.registration_source,
          referralSource: r.referral_source,
          assignedDoctorId: r.assigned_doctor_id,
          assignedDoctorName: r.assigned_doctor_name ?? null,
          medicalHistory: r.medical_history,
          existingConditions: r.existing_conditions,
          currentMedications: r.current_medications,
          allergies: r.allergies,
          clinicalNotes: r.clinical_notes,
          status: r.status,
          sourceLeadId: r.source_lead_id,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        };
      },
      insertPatient: async (p) => {
        await client.query(
          `INSERT INTO patients (id, patient_code, full_name, phone, date_of_birth, age, gender, address, area_thana, emergency_contact, registration_date, registration_source, referral_source, assigned_doctor_id, medical_history, existing_conditions, current_medications, allergies, clinical_notes, status, source_lead_id, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)`,
          [
            p.id,
            p.patientCode,
            p.fullName,
            p.phone,
            p.dateOfBirth,
            p.age,
            p.gender,
            p.address,
            p.areaThana,
            p.emergencyContact,
            p.registrationDate,
            p.registrationSource,
            p.referralSource,
            p.assignedDoctorId,
            p.medicalHistory,
            p.existingConditions,
            p.currentMedications,
            p.allergies,
            p.clinicalNotes,
            p.status,
            p.sourceLeadId,
            p.createdAt,
            p.updatedAt,
          ],
        );
      },
      updatePatient: async (p) => {
        await client.query(
          `UPDATE patients SET full_name=$2, phone=$3, date_of_birth=$4, age=$5, gender=$6, address=$7, area_thana=$8, emergency_contact=$9, assigned_doctor_id=$10, medical_history=$11, existing_conditions=$12, current_medications=$13, allergies=$14, clinical_notes=$15, status=$16, updated_at=NOW() WHERE id=$1`,
          [
            p.id,
            p.fullName,
            p.phone,
            p.dateOfBirth,
            p.age,
            p.gender,
            p.address,
            p.areaThana,
            p.emergencyContact,
            p.assignedDoctorId,
            p.medicalHistory,
            p.existingConditions,
            p.currentMedications,
            p.allergies,
            p.clinicalNotes,
            p.status,
          ],
        );
      },

      listTreatments: async () => {
        const { rows } = await client.query(
          `SELECT t.*, st.name AS assigned_doctor_name
           FROM eecp_treatments t
           LEFT JOIN staff_profiles st ON st.id = t.assigned_doctor_id
           ORDER BY t.created_at DESC`,
        );
        return rows.map((r) => ({
          id: r.id,
          treatmentCode: r.treatment_code,
          patientId: r.patient_id,
          packageFeePaisa: r.package_fee_paisa,
          discountPaisa: r.discount_paisa,
          netPackagePaisa: r.net_package_paisa,
          startDate: r.start_date,
          expectedCompletionDate: r.expected_completion_date,
          assignedDoctorId: r.assigned_doctor_id,
          assignedDoctorName: r.assigned_doctor_name ?? null,
          status: r.status,
          completedSessionsCount: r.completed_sessions_count,
          totalSessionsTarget: 35,
          completedAt: r.completed_at ? toIso(r.completed_at) : null,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        }));
      },
      findTreatmentById: async (id) => {
        const { rows } = await client.query(
          `SELECT t.*, st.name AS assigned_doctor_name
           FROM eecp_treatments t
           LEFT JOIN staff_profiles st ON st.id = t.assigned_doctor_id
           WHERE t.id=$1 FOR UPDATE OF t`,
          [id],
        );
        if (!rows[0]) return null;
        const r = rows[0];
        return {
          id: r.id,
          treatmentCode: r.treatment_code,
          patientId: r.patient_id,
          packageFeePaisa: r.package_fee_paisa,
          discountPaisa: r.discount_paisa,
          netPackagePaisa: r.net_package_paisa,
          startDate: r.start_date,
          expectedCompletionDate: r.expected_completion_date,
          assignedDoctorId: r.assigned_doctor_id,
          assignedDoctorName: r.assigned_doctor_name ?? null,
          status: r.status,
          completedSessionsCount: r.completed_sessions_count,
          totalSessionsTarget: 35,
          completedAt: r.completed_at ? toIso(r.completed_at) : null,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        };
      },
      insertTreatment: async (t) => {
        await client.query(
          `INSERT INTO eecp_treatments (id, treatment_code, patient_id, package_fee_paisa, discount_paisa, net_package_paisa, start_date, expected_completion_date, assigned_doctor_id, status, completed_sessions_count, total_sessions_target, completed_at, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            t.id,
            t.treatmentCode,
            t.patientId,
            t.packageFeePaisa,
            t.discountPaisa,
            t.netPackagePaisa,
            t.startDate,
            t.expectedCompletionDate,
            t.assignedDoctorId,
            t.status,
            t.completedSessionsCount,
            t.totalSessionsTarget,
            t.completedAt,
            t.createdAt,
            t.updatedAt,
          ],
        );
      },
      updateTreatment: async (t) => {
        await client.query(
          `UPDATE eecp_treatments SET status=$2, completed_sessions_count=$3, completed_at=$4, assigned_doctor_id=$5, updated_at=NOW() WHERE id=$1`,
          [t.id, t.status, t.completedSessionsCount, t.completedAt, t.assignedDoctorId],
        );
      },

      listSessions: async (treatmentId) => {
        const sql = `SELECT s.*, m.name AS machine_name, op.name AS operator_name, doc.name AS doctor_name
           FROM eecp_sessions s
           LEFT JOIN eecp_machines m ON m.id = s.machine_id
           LEFT JOIN staff_profiles op ON op.id = s.operator_id
           LEFT JOIN staff_profiles doc ON doc.id = s.doctor_id
           ${treatmentId ? 'WHERE s.treatment_id = $1' : ''}
           ORDER BY s.session_number ASC, s.created_at ASC`;
        const { rows } = treatmentId ? await client.query(sql, [treatmentId]) : await client.query(sql);
        return rows.map((r) => ({
          id: r.id,
          sessionCode: r.session_code,
          treatmentId: r.treatment_id,
          patientId: r.patient_id,
          sessionNumber: r.session_number,
          sessionDate: r.session_date,
          startTime: r.start_time,
          endTime: r.end_time,
          machineId: r.machine_id,
          machineName: r.machine_name ?? '',
          preBp: r.pre_bp,
          postBp: r.post_bp,
          prePulse: r.pre_pulse,
          postPulse: r.post_pulse,
          dsRatio: r.ds_ratio,
          operatorId: r.operator_id,
          operatorName: r.operator_name ?? null,
          doctorId: r.doctor_id,
          doctorName: r.doctor_name ?? null,
          notes: r.notes,
          status: r.status,
          appointmentId: r.appointment_id,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        }));
      },
      findSessionById: async (id) => {
        const { rows } = await client.query(
          `SELECT s.*, m.name AS machine_name, op.name AS operator_name, doc.name AS doctor_name
           FROM eecp_sessions s
           LEFT JOIN eecp_machines m ON m.id = s.machine_id
           LEFT JOIN staff_profiles op ON op.id = s.operator_id
           LEFT JOIN staff_profiles doc ON doc.id = s.doctor_id
           WHERE s.id=$1 FOR UPDATE OF s`,
          [id],
        );
        if (!rows[0]) return null;
        const r = rows[0];
        return {
          id: r.id,
          sessionCode: r.session_code,
          treatmentId: r.treatment_id,
          patientId: r.patient_id,
          sessionNumber: r.session_number,
          sessionDate: r.session_date,
          startTime: r.start_time,
          endTime: r.end_time,
          machineId: r.machine_id,
          machineName: r.machine_name ?? '',
          preBp: r.pre_bp,
          postBp: r.post_bp,
          prePulse: r.pre_pulse,
          postPulse: r.post_pulse,
          dsRatio: r.ds_ratio,
          operatorId: r.operator_id,
          operatorName: r.operator_name ?? null,
          doctorId: r.doctor_id,
          doctorName: r.doctor_name ?? null,
          notes: r.notes,
          status: r.status,
          appointmentId: r.appointment_id,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        };
      },
      insertSession: async (ses) => {
        await client.query(
          `INSERT INTO eecp_sessions (id, session_code, treatment_id, patient_id, session_number, session_date, start_time, end_time, machine_id, pre_bp, post_bp, pre_pulse, post_pulse, ds_ratio, operator_id, doctor_id, notes, status, appointment_id, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
          [
            ses.id,
            ses.sessionCode,
            ses.treatmentId,
            ses.patientId,
            ses.sessionNumber,
            ses.sessionDate,
            ses.startTime,
            ses.endTime,
            ses.machineId,
            ses.preBp,
            ses.postBp,
            ses.prePulse,
            ses.postPulse,
            ses.dsRatio,
            ses.operatorId,
            ses.doctorId,
            ses.notes,
            ses.status,
            ses.appointmentId,
            ses.createdAt,
            ses.updatedAt,
          ],
        );
      },
      updateSession: async (ses) => {
        await client.query(
          `UPDATE eecp_sessions SET session_number=$2, session_date=$3, start_time=$4, end_time=$5, machine_id=$6, pre_bp=$7, post_bp=$8, pre_pulse=$9, post_pulse=$10, ds_ratio=$11, operator_id=$12, doctor_id=$13, notes=$14, status=$15, updated_at=NOW() WHERE id=$1`,
          [
            ses.id,
            ses.sessionNumber,
            ses.sessionDate,
            ses.startTime,
            ses.endTime,
            ses.machineId,
            ses.preBp,
            ses.postBp,
            ses.prePulse,
            ses.postPulse,
            ses.dsRatio,
            ses.operatorId,
            ses.doctorId,
            ses.notes,
            ses.status,
          ],
        );
      },

      acquireAppointmentDateLock: async (appointmentDate) => {
        await client.query("SELECT pg_advisory_xact_lock(hashtext('apt:' || $1))", [
          appointmentDate,
        ]);
      },
      listAppointments: async () => {
        const { rows } = await client.query(
          `SELECT a.*, p.full_name AS patient_name, p.patient_code, m.name AS machine_name, st.name AS staff_name, doc.name AS doctor_name
           FROM appointments a
           JOIN patients p ON p.id = a.patient_id
           JOIN eecp_machines m ON m.id = a.machine_id
           LEFT JOIN staff_profiles st ON st.id = a.staff_id
           LEFT JOIN staff_profiles doc ON doc.id = a.doctor_id
           ORDER BY a.appointment_date ASC, a.start_time ASC`,
        );
        return rows.map((r) => ({
          id: r.id,
          appointmentCode: r.appointment_code,
          patientId: r.patient_id,
          patientName: r.patient_name,
          patientCode: r.patient_code,
          treatmentId: r.treatment_id,
          machineId: r.machine_id,
          machineName: r.machine_name,
          staffId: r.staff_id,
          staffName: r.staff_name ?? null,
          doctorId: r.doctor_id,
          doctorName: r.doctor_name ?? null,
          appointmentDate: r.appointment_date,
          startTime: r.start_time,
          endTime: r.end_time,
          durationMinutes: r.duration_minutes,
          appointmentType: r.appointment_type,
          status: r.status,
          notes: r.notes,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        }));
      },
      findAppointmentById: async (id) => {
        const { rows } = await client.query(
          `SELECT a.*, p.full_name AS patient_name, p.patient_code, m.name AS machine_name, st.name AS staff_name, doc.name AS doctor_name
           FROM appointments a
           JOIN patients p ON p.id = a.patient_id
           JOIN eecp_machines m ON m.id = a.machine_id
           LEFT JOIN staff_profiles st ON st.id = a.staff_id
           LEFT JOIN staff_profiles doc ON doc.id = a.doctor_id
           WHERE a.id=$1 FOR UPDATE OF a`,
          [id],
        );
        if (!rows[0]) return null;
        const r = rows[0];
        return {
          id: r.id,
          appointmentCode: r.appointment_code,
          patientId: r.patient_id,
          patientName: r.patient_name,
          patientCode: r.patient_code,
          treatmentId: r.treatment_id,
          machineId: r.machine_id,
          machineName: r.machine_name,
          staffId: r.staff_id,
          staffName: r.staff_name ?? null,
          doctorId: r.doctor_id,
          doctorName: r.doctor_name ?? null,
          appointmentDate: r.appointment_date,
          startTime: r.start_time,
          endTime: r.end_time,
          durationMinutes: r.duration_minutes,
          appointmentType: r.appointment_type,
          status: r.status,
          notes: r.notes,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        };
      },
      insertAppointment: async (a) => {
        await client.query(
          `INSERT INTO appointments (id, appointment_code, patient_id, treatment_id, machine_id, staff_id, doctor_id, appointment_date, start_time, end_time, duration_minutes, appointment_type, status, notes, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [
            a.id,
            a.appointmentCode,
            a.patientId,
            a.treatmentId,
            a.machineId,
            a.staffId,
            a.doctorId,
            a.appointmentDate,
            a.startTime,
            a.endTime,
            a.durationMinutes,
            a.appointmentType,
            a.status,
            a.notes,
            a.createdAt,
            a.updatedAt,
          ],
        );
      },
      updateAppointment: async (a) => {
        await client.query(
          `UPDATE appointments SET machine_id=$2, staff_id=$3, doctor_id=$4, appointment_date=$5, start_time=$6, end_time=$7, duration_minutes=$8, status=$9, notes=$10, updated_at=NOW() WHERE id=$1`,
          [
            a.id,
            a.machineId,
            a.staffId,
            a.doctorId,
            a.appointmentDate,
            a.startTime,
            a.endTime,
            a.durationMinutes,
            a.status,
            a.notes,
          ],
        );
      },

      listBankProviders: async () => {
        const { rows } = await client.query('SELECT * FROM bank_providers ORDER BY created_at DESC');
        return rows.map((r) => ({
          id: r.id,
          bankCode: r.bank_code,
          bankName: r.bank_name,
          accountName: r.account_name,
          maskedAccountNumber: r.masked_account_number,
          accountLast4: r.account_last4,
          branch: r.branch,
          routingNumber: r.routing_number,
          accountType: r.account_type,
          status: r.status,
          notes: r.notes,
          createdBy: r.created_by,
          createdAt: toIso(r.created_at),
        }));
      },
      findBankProviderById: async (id) => {
        const { rows } = await client.query('SELECT * FROM bank_providers WHERE id=$1', [id]);
        if (!rows[0]) return null;
        const r = rows[0];
        return {
          id: r.id,
          bankCode: r.bank_code,
          bankName: r.bank_name,
          accountName: r.account_name,
          maskedAccountNumber: r.masked_account_number,
          accountLast4: r.account_last4,
          branch: r.branch,
          routingNumber: r.routing_number,
          accountType: r.account_type,
          status: r.status,
          notes: r.notes,
          createdBy: r.created_by,
          createdAt: toIso(r.created_at),
        };
      },
      insertBankProvider: async (b) => {
        await client.query(
          `INSERT INTO bank_providers (id, bank_code, bank_name, account_name, masked_account_number, account_last4, branch, routing_number, account_type, status, notes, created_by, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [
            b.id,
            b.bankCode,
            b.bankName,
            b.accountName,
            b.maskedAccountNumber,
            b.accountLast4,
            b.branch,
            b.routingNumber,
            b.accountType,
            b.status,
            b.notes,
            b.createdBy,
            b.createdAt,
          ],
        );
      },
      updateBankProvider: async (b) => {
        await client.query(
          `UPDATE bank_providers SET bank_name=$2, account_name=$3, masked_account_number=$4, account_last4=$5, branch=$6, routing_number=$7, account_type=$8, status=$9, notes=$10 WHERE id=$1`,
          [
            b.id,
            b.bankName,
            b.accountName,
            b.maskedAccountNumber,
            b.accountLast4,
            b.branch,
            b.routingNumber,
            b.accountType,
            b.status,
            b.notes,
          ],
        );
      },
      deleteBankProvider: async (id) => {
        await client.query('DELETE FROM bank_providers WHERE id=$1', [id]);
      },

      listMfsProviders: async () => {
        const { rows } = await client.query('SELECT * FROM mfs_providers ORDER BY created_at DESC');
        return rows.map((r) => ({
          id: r.id,
          providerCode: r.provider_code,
          providerName: r.provider_name,
          accountName: r.account_name,
          maskedAccountNumber: r.masked_account_number,
          accountLast4: r.account_last4,
          accountType: r.account_type,
          status: r.status,
          notes: r.notes,
          createdBy: r.created_by,
          createdAt: toIso(r.created_at),
        }));
      },
      findMfsProviderById: async (id) => {
        const { rows } = await client.query('SELECT * FROM mfs_providers WHERE id=$1', [id]);
        if (!rows[0]) return null;
        const r = rows[0];
        return {
          id: r.id,
          providerCode: r.provider_code,
          providerName: r.provider_name,
          accountName: r.account_name,
          maskedAccountNumber: r.masked_account_number,
          accountLast4: r.account_last4,
          accountType: r.account_type,
          status: r.status,
          notes: r.notes,
          createdBy: r.created_by,
          createdAt: toIso(r.created_at),
        };
      },
      insertMfsProvider: async (m) => {
        await client.query(
          `INSERT INTO mfs_providers (id, provider_code, provider_name, account_name, masked_account_number, account_last4, account_type, status, notes, created_by, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            m.id,
            m.providerCode,
            m.providerName,
            m.accountName,
            m.maskedAccountNumber,
            m.accountLast4,
            m.accountType,
            m.status,
            m.notes,
            m.createdBy,
            m.createdAt,
          ],
        );
      },
      updateMfsProvider: async (m) => {
        await client.query(
          `UPDATE mfs_providers SET provider_name=$2, account_name=$3, masked_account_number=$4, account_last4=$5, account_type=$6, status=$7, notes=$8 WHERE id=$1`,
          [m.id, m.providerName, m.accountName, m.maskedAccountNumber, m.accountLast4, m.accountType, m.status, m.notes],
        );
      },
      deleteMfsProvider: async (id) => {
        await client.query('DELETE FROM mfs_providers WHERE id=$1', [id]);
      },

      listPayments: async () => {
        const { rows } = await client.query(
          `SELECT pay.*, p.patient_code, p.full_name AS patient_name
           FROM payments pay
           JOIN patients p ON p.id = pay.patient_id
           ORDER BY pay.created_at DESC`,
        );
        return rows.map((r) => ({
          id: r.id,
          paymentCode: r.payment_code,
          receiptNumber: r.receipt_number,
          patientId: r.patient_id,
          patientCode: r.patient_code,
          patientName: r.patient_name,
          treatmentId: r.treatment_id,
          paymentDatetime: r.payment_datetime,
          amountPaisa: r.amount_paisa,
          paymentMethod: r.payment_method,
          providerType: r.provider_type,
          providerId: r.provider_id,
          providerSnapshot: r.provider_snapshot,
          externalTrxId: r.external_trx_id,
          maskedSenderAccount: r.masked_sender_account,
          previousBalancePaisa: r.previous_balance_paisa,
          remainingBalanceSnapshotPaisa: r.remaining_balance_snapshot_paisa,
          receivedById: r.received_by_id,
          receivedByName: r.received_by_name,
          verificationStatus: r.verification_status,
          verifiedById: r.verified_by_id,
          verifiedByName: r.verified_by_name,
          verifiedAt: r.verified_at ? toIso(r.verified_at) : null,
          rejectionReason: r.rejection_reason,
          remarks: r.remarks,
          createdAt: toIso(r.created_at),
        }));
      },
      findPaymentById: async (id) => {
        const { rows } = await client.query(
          `SELECT pay.*, p.patient_code, p.full_name AS patient_name
           FROM payments pay
           JOIN patients p ON p.id = pay.patient_id
           WHERE pay.id=$1 FOR UPDATE OF pay`,
          [id],
        );
        if (!rows[0]) return null;
        const r = rows[0];
        return {
          id: r.id,
          paymentCode: r.payment_code,
          receiptNumber: r.receipt_number,
          patientId: r.patient_id,
          patientCode: r.patient_code,
          patientName: r.patient_name,
          treatmentId: r.treatment_id,
          paymentDatetime: r.payment_datetime,
          amountPaisa: r.amount_paisa,
          paymentMethod: r.payment_method,
          providerType: r.provider_type,
          providerId: r.provider_id,
          providerSnapshot: r.provider_snapshot,
          externalTrxId: r.external_trx_id,
          maskedSenderAccount: r.masked_sender_account,
          previousBalancePaisa: r.previous_balance_paisa,
          remainingBalanceSnapshotPaisa: r.remaining_balance_snapshot_paisa,
          receivedById: r.received_by_id,
          receivedByName: r.received_by_name,
          verificationStatus: r.verification_status,
          verifiedById: r.verified_by_id,
          verifiedByName: r.verified_by_name,
          verifiedAt: r.verified_at ? toIso(r.verified_at) : null,
          rejectionReason: r.rejection_reason,
          remarks: r.remarks,
          createdAt: toIso(r.created_at),
        };
      },
      insertPayment: async (pay) => {
        await client.query(
          `INSERT INTO payments (id, payment_code, receipt_number, patient_id, treatment_id, payment_datetime, amount_paisa, payment_method, provider_type, provider_id, provider_snapshot, external_trx_id, masked_sender_account, previous_balance_paisa, remaining_balance_snapshot_paisa, received_by_id, received_by_name, verification_status, verified_by_id, verified_by_name, verified_at, rejection_reason, remarks, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)`,
          [
            pay.id,
            pay.paymentCode,
            pay.receiptNumber,
            pay.patientId,
            pay.treatmentId,
            pay.paymentDatetime,
            pay.amountPaisa,
            pay.paymentMethod,
            pay.providerType,
            pay.providerId,
            pay.providerSnapshot ? JSON.stringify(pay.providerSnapshot) : null,
            pay.externalTrxId,
            pay.maskedSenderAccount,
            pay.previousBalancePaisa,
            pay.remainingBalanceSnapshotPaisa,
            pay.receivedById,
            pay.receivedByName,
            pay.verificationStatus,
            pay.verifiedById,
            pay.verifiedByName,
            pay.verifiedAt,
            pay.rejectionReason,
            pay.remarks,
            pay.createdAt,
          ],
        );
      },
      updatePayment: async (pay) => {
        await client.query(
          `UPDATE payments SET verification_status=$2, verified_by_id=$3, verified_by_name=$4, verified_at=$5, rejection_reason=$6, remaining_balance_snapshot_paisa=$7, remarks=$8 WHERE id=$1`,
          [
            pay.id,
            pay.verificationStatus,
            pay.verifiedById,
            pay.verifiedByName,
            pay.verifiedAt,
            pay.rejectionReason,
            pay.remainingBalanceSnapshotPaisa,
            pay.remarks,
          ],
        );
      },

      listInstallments: async (treatmentId) => {
        const { rows } = treatmentId
          ? await client.query(
              'SELECT * FROM installment_plans WHERE treatment_id=$1 ORDER BY installment_number ASC',
              [treatmentId],
            )
          : await client.query('SELECT * FROM installment_plans ORDER BY due_date ASC');
        return rows.map((r) => ({
          id: r.id,
          treatmentId: r.treatment_id,
          patientId: r.patient_id,
          installmentNumber: r.installment_number,
          dueDate: r.due_date,
          amountPaisa: r.amount_paisa,
          status: r.status,
          notes: r.notes,
        }));
      },
      findInstallmentById: async (id) => {
        const { rows } = await client.query(
          'SELECT * FROM installment_plans WHERE id=$1 FOR UPDATE',
          [id],
        );
        if (!rows[0]) return null;
        const r = rows[0];
        return {
          id: r.id,
          treatmentId: r.treatment_id,
          patientId: r.patient_id,
          installmentNumber: r.installment_number,
          dueDate: r.due_date,
          amountPaisa: r.amount_paisa,
          status: r.status,
          notes: r.notes,
        };
      },
      insertInstallment: async (ins) => {
        await client.query(
          `INSERT INTO installment_plans (id, treatment_id, patient_id, installment_number, due_date, amount_paisa, status, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [ins.id, ins.treatmentId, ins.patientId, ins.installmentNumber, ins.dueDate, ins.amountPaisa, ins.status, ins.notes],
        );
      },
      updateInstallment: async (ins) => {
        await client.query('UPDATE installment_plans SET status=$2, notes=$3 WHERE id=$1', [
          ins.id,
          ins.status,
          ins.notes,
        ]);
      },

      listRefunds: async () => {
        const { rows } = await client.query(
          `SELECT r.*, p.patient_code, p.full_name AS patient_name
           FROM refunds r
           JOIN patients p ON p.id = r.patient_id
           ORDER BY r.created_at DESC`,
        );
        return rows.map((r) => ({
          id: r.id,
          refundCode: r.refund_code,
          patientId: r.patient_id,
          patientCode: r.patient_code,
          patientName: r.patient_name,
          treatmentId: r.treatment_id,
          paymentId: r.payment_id,
          refundDate: r.refund_date,
          amountPaisa: r.amount_paisa,
          refundMethod: r.refund_method,
          reason: r.reason,
          verificationStatus: r.verification_status,
          verifiedById: r.verified_by_id,
          verifiedByName: r.verified_by_name,
          verifiedAt: r.verified_at ? toIso(r.verified_at) : null,
          createdById: r.created_by_id,
          createdByName: r.created_by_name,
          createdAt: toIso(r.created_at),
        }));
      },
      findRefundById: async (id) => {
        const { rows } = await client.query(
          `SELECT r.*, p.patient_code, p.full_name AS patient_name
           FROM refunds r
           JOIN patients p ON p.id = r.patient_id
           WHERE r.id=$1 FOR UPDATE OF r`,
          [id],
        );
        if (!rows[0]) return null;
        const r = rows[0];
        return {
          id: r.id,
          refundCode: r.refund_code,
          patientId: r.patient_id,
          patientCode: r.patient_code,
          patientName: r.patient_name,
          treatmentId: r.treatment_id,
          paymentId: r.payment_id,
          refundDate: r.refund_date,
          amountPaisa: r.amount_paisa,
          refundMethod: r.refund_method,
          reason: r.reason,
          verificationStatus: r.verification_status,
          verifiedById: r.verified_by_id,
          verifiedByName: r.verified_by_name,
          verifiedAt: r.verified_at ? toIso(r.verified_at) : null,
          createdById: r.created_by_id,
          createdByName: r.created_by_name,
          createdAt: toIso(r.created_at),
        };
      },
      insertRefund: async (ref) => {
        await client.query(
          `INSERT INTO refunds (id, refund_code, patient_id, treatment_id, payment_id, refund_date, amount_paisa, refund_method, reason, verification_status, verified_by_id, verified_by_name, verified_at, created_by_id, created_by_name, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [
            ref.id,
            ref.refundCode,
            ref.patientId,
            ref.treatmentId,
            ref.paymentId,
            ref.refundDate,
            ref.amountPaisa,
            ref.refundMethod,
            ref.reason,
            ref.verificationStatus,
            ref.verifiedById,
            ref.verifiedByName,
            ref.verifiedAt,
            ref.createdById,
            ref.createdByName,
            ref.createdAt,
          ],
        );
      },
      updateRefund: async (ref) => {
        await client.query(
          `UPDATE refunds SET verification_status=$2, verified_by_id=$3, verified_by_name=$4, verified_at=$5 WHERE id=$1`,
          [ref.id, ref.verificationStatus, ref.verifiedById, ref.verifiedByName, ref.verifiedAt],
        );
      },

      listExpenses: async () => {
        const { rows } = await client.query('SELECT * FROM expenses ORDER BY expense_date DESC, created_at DESC');
        return rows.map((r) => ({
          id: r.id,
          expenseCode: r.expense_code,
          voucherNumber: r.voucher_number,
          expenseDate: r.expense_date,
          category: r.category,
          description: r.description,
          amountPaisa: r.amount_paisa,
          paymentMethod: r.payment_method,
          paidTo: r.paid_to,
          reference: r.reference,
          recordedById: r.recorded_by_id,
          recordedByName: r.recorded_by_name,
          approvedById: r.approved_by_id,
          approvedByName: r.approved_by_name,
          approvedAt: r.approved_at ? toIso(r.approved_at) : null,
          status: r.status,
          rejectionReason: r.rejection_reason,
          notes: r.notes,
          createdAt: toIso(r.created_at),
        }));
      },
      findExpenseById: async (id) => {
        const { rows } = await client.query('SELECT * FROM expenses WHERE id=$1 FOR UPDATE', [id]);
        if (!rows[0]) return null;
        const r = rows[0];
        return {
          id: r.id,
          expenseCode: r.expense_code,
          voucherNumber: r.voucher_number,
          expenseDate: r.expense_date,
          category: r.category,
          description: r.description,
          amountPaisa: r.amount_paisa,
          paymentMethod: r.payment_method,
          paidTo: r.paid_to,
          reference: r.reference,
          recordedById: r.recorded_by_id,
          recordedByName: r.recorded_by_name,
          approvedById: r.approved_by_id,
          approvedByName: r.approved_by_name,
          approvedAt: r.approved_at ? toIso(r.approved_at) : null,
          status: r.status,
          rejectionReason: r.rejection_reason,
          notes: r.notes,
          createdAt: toIso(r.created_at),
        };
      },
      insertExpense: async (exp) => {
        await client.query(
          `INSERT INTO expenses (id, expense_code, voucher_number, expense_date, category, description, amount_paisa, payment_method, paid_to, reference, recorded_by_id, recorded_by_name, approved_by_id, approved_by_name, approved_at, status, rejection_reason, notes, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
          [
            exp.id,
            exp.expenseCode,
            exp.voucherNumber,
            exp.expenseDate,
            exp.category,
            exp.description,
            exp.amountPaisa,
            exp.paymentMethod,
            exp.paidTo,
            exp.reference,
            exp.recordedById,
            exp.recordedByName,
            exp.approvedById,
            exp.approvedByName,
            exp.approvedAt,
            exp.status,
            exp.rejectionReason,
            exp.notes,
            exp.createdAt,
          ],
        );
      },
      updateExpense: async (exp) => {
        await client.query(
          `UPDATE expenses SET expense_date=$2, category=$3, description=$4, amount_paisa=$5, payment_method=$6, paid_to=$7, reference=$8, approved_by_id=$9, approved_by_name=$10, approved_at=$11, status=$12, rejection_reason=$13, notes=$14 WHERE id=$1`,
          [
            exp.id,
            exp.expenseDate,
            exp.category,
            exp.description,
            exp.amountPaisa,
            exp.paymentMethod,
            exp.paidTo,
            exp.reference,
            exp.approvedById,
            exp.approvedByName,
            exp.approvedAt,
            exp.status,
            exp.rejectionReason,
            exp.notes,
          ],
        );
      },

      listAuditLogs: async (limit = 1000) => {
        const { rows } =
          limit > 0
            ? await client.query('SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT $1', [limit])
            : await client.query('SELECT * FROM audit_logs ORDER BY timestamp DESC');
        return rows.map((r) => ({
          id: r.id,
          auditCode: r.audit_code,
          timestamp: toIso(r.timestamp),
          userId: r.user_id,
          userName: r.user_name,
          userRole: r.user_role,
          action: r.action,
          module: r.module,
          recordType: r.record_type,
          recordId: r.record_id,
          description: r.description,
          previousValues: r.previous_values,
          newValues: r.new_values,
          success: r.success,
          reason: r.reason,
          ipAddress: r.ip_address,
        }));
      },
      insertAuditLog: async (aud) => {
        await client.query(
          `INSERT INTO audit_logs (id, audit_code, timestamp, user_id, user_name, user_role, action, module, record_type, record_id, description, previous_values, new_values, success, reason, ip_address)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14,$15,$16)`,
          [
            aud.id,
            aud.auditCode,
            aud.timestamp,
            aud.userId,
            aud.userName,
            aud.userRole,
            aud.action,
            aud.module,
            aud.recordType,
            aud.recordId,
            aud.description,
            aud.previousValues ? JSON.stringify(aud.previousValues) : null,
            aud.newValues ? JSON.stringify(aud.newValues) : null,
            aud.success,
            aud.reason,
            aud.ipAddress,
          ],
        );
      },

      listBackups: async () => {
        const { rows } = await client.query('SELECT * FROM backups ORDER BY created_at DESC');
        return rows.map((r) => ({
          id: r.id,
          backupCode: r.backup_code,
          createdAt: toIso(r.created_at),
          createdById: r.created_by_id,
          createdByName: r.created_by_name,
          environmentMode: r.environment_mode,
          scope: r.scope,
          recordCounts: r.record_counts,
          checksumSha256: r.checksum_sha256,
          status: r.status,
          notes: r.notes,
        }));
      },
      findBackupById: async (id) => {
        const { rows } = await client.query('SELECT * FROM backups WHERE id=$1', [id]);
        if (!rows[0]) return null;
        const r = rows[0];
        return {
          id: r.id,
          backupCode: r.backup_code,
          createdAt: toIso(r.created_at),
          createdById: r.created_by_id,
          createdByName: r.created_by_name,
          environmentMode: r.environment_mode,
          scope: r.scope,
          recordCounts: r.record_counts,
          checksumSha256: r.checksum_sha256,
          status: r.status,
          notes: r.notes,
        };
      },
      insertBackup: async (bkp, snapshotData) => {
        await client.query(
          `INSERT INTO backups (id, backup_code, created_at, created_by_id, created_by_name, environment_mode, scope, record_counts, checksum_sha256, status, notes, snapshot_data)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12::jsonb)`,
          [
            bkp.id,
            bkp.backupCode,
            bkp.createdAt,
            bkp.createdById,
            bkp.createdByName,
            bkp.environmentMode,
            bkp.scope,
            JSON.stringify(bkp.recordCounts),
            bkp.checksumSha256,
            bkp.status,
            bkp.notes,
            snapshotData ? JSON.stringify(snapshotData) : null,
          ],
        );
      },
      updateBackupStatus: async (id, status) => {
        await client.query('UPDATE backups SET status=$2 WHERE id=$1', [id, status]);
      },
    };
  }

  async createSession(s: SessionRecord): Promise<void> {
    await this.ensureInitialized();
    await this.pool.query(
      `INSERT INTO user_sessions (id, user_id, token_hash, ip_address, expires_at, created_at)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [s.id, s.userId, s.tokenHash, s.ipAddress, s.expiresAt, s.createdAt],
    );
  }

  async findActiveSessionByTokenHash(
    tokenHash: string,
  ): Promise<{ session: SessionRecord; user: StoredUserRecord } | null> {
    await this.ensureInitialized();
    const { rows } = await this.pool.query(
      `SELECT s.*, u.id AS u_id, u.user_code, u.name, u.email, u.phone, u.password_hash, u.role, u.permissions, u.is_main_admin, u.status, u.last_login, u.created_at AS u_created_at
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > NOW() AND u.status = 'Active'
       LIMIT 1`,
      [tokenHash],
    );
    if (!rows[0]) return null;
    const r = rows[0];
    return {
      session: {
        id: r.id,
        userId: r.user_id,
        tokenHash: r.token_hash,
        ipAddress: r.ip_address,
        expiresAt: toIso(r.expires_at),
        revokedAt: null,
        createdAt: toIso(r.created_at),
      },
      user: {
        id: r.u_id,
        userCode: r.user_code,
        name: r.name,
        email: r.email,
        phone: r.phone,
        passwordHash: r.password_hash,
        role: r.role,
        permissions: r.permissions ?? [],
        isMainAdmin: r.is_main_admin,
        status: r.status,
        createdAt: toIso(r.u_created_at),
        lastLogin: r.last_login ? toIso(r.last_login) : null,
      },
    };
  }

  async revokeSession(tokenHash: string): Promise<void> {
    await this.ensureInitialized();
    await this.pool.query('UPDATE user_sessions SET revoked_at = NOW() WHERE token_hash = $1', [
      tokenHash,
    ]);
  }

  async revokeUserSessions(userId: string): Promise<void> {
    await this.ensureInitialized();
    await this.pool.query(
      'UPDATE user_sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL',
      [userId],
    );
  }

  async appendAuditLog(log: AuditLog): Promise<void> {
    await this.withTransaction(async (tx) => {
      await tx.insertAuditLog(log);
    });
  }

  async resetDemoData(): Promise<void> {
    throw new Error(
      'PostgreSQL demo reset requires running the database reset migration explicitly in demo environment.',
    );
  }

  async exportBackupSnapshot(): Promise<ErpDataset> {
    return this.withTransaction(async (tx) => {
      const settings = await tx.getSettings();
      const users = await tx.listUsers();
      return {
        settings,
        mainAdminClaimed: await tx.isMainAdminClaimed(),
        users,
        staff: await tx.listStaff(),
        machines: await tx.listMachines(),
        seminars: await tx.listSeminars(),
        seminarRegistrations: await tx.listSeminarRegistrations(),
        leadActivities: await tx.listLeadActivities(),
        patients: await tx.listPatients(),
        treatments: await tx.listTreatments(),
        sessions: await tx.listSessions(),
        appointments: await tx.listAppointments(),
        bankProviders: await tx.listBankProviders(),
        mfsProviders: await tx.listMfsProviders(),
        payments: await tx.listPayments(),
        installments: await tx.listInstallments(),
        refunds: await tx.listRefunds(),
        expenses: await tx.listExpenses(),
        auditLogs: await tx.listAuditLogs(0),
        backups: await tx.listBackups(),
      };
    });
  }

  async restoreBackupSnapshot(_snapshot: ErpDataset, backupId: string): Promise<void> {
    await this.ensureInitialized();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('lid_erp_restore'))");

      const { rows } = await client.query(
        'SELECT id, checksum_sha256, snapshot_data FROM backups WHERE id = $1 FOR UPDATE',
        [backupId],
      );
      if (!rows[0] || !rows[0].snapshot_data) {
        throw new Error('Backup snapshot payload not found in database.');
      }

      const storedChecksum = String(rows[0].checksum_sha256);
      const snapshot = rows[0].snapshot_data as ErpDataset;
      if (storedChecksum !== 'demo-initial-checksum-verified') {
        const computed = computeSha256(snapshot);
        if (computed !== storedChecksum) {
          throw new Error('Backup integrity check failed: SHA-256 checksum mismatch.');
        }
      }

      // Clear mutable domain tables in FK-safe order (preserving immutable audit_logs and backups)
      await client.query('DELETE FROM user_sessions');
      await client.query('DELETE FROM installment_plans');
      await client.query('DELETE FROM refunds');
      await client.query('DELETE FROM payments');
      await client.query('DELETE FROM expenses');
      await client.query('DELETE FROM appointments');
      await client.query('DELETE FROM eecp_sessions');
      await client.query('DELETE FROM eecp_treatments');
      await client.query('DELETE FROM seminar_lead_activities');
      await client.query('DELETE FROM seminar_registrations');
      await client.query('DELETE FROM seminars');
      await client.query('DELETE FROM patients');
      await client.query('DELETE FROM bank_providers');
      await client.query('DELETE FROM mfs_providers');
      await client.query('DELETE FROM eecp_machines');
      await client.query('DELETE FROM staff_profiles');

      const snapshotUserIds = (snapshot.users ?? []).map((u) => u.id);
      await client.query(
        'DELETE FROM users WHERE is_main_admin = FALSE AND NOT (id = ANY($1::text[]))',
        [snapshotUserIds],
      );

      const s = snapshot.settings;
      const enforcedMode =
        process.env['ERP_ENV_MODE'] === 'production' ? 'production' : s.environmentMode;
      await client.query(
        `UPDATE clinic_settings SET
          clinic_name=$1, address=$2, phone=$3, email=$4, operating_hours_start=$5,
          operating_hours_end=$6, appointment_duration_minutes=$7, patient_id_prefix=$8,
          receipt_prefix=$9, default_package_fee_paisa=$10, session_timeout_minutes=$11,
          enforce_duplicate_trx_id_check=$12, require_follow_up_reminder_alerts=$13,
          backup_retention_days=$14, environment_mode=$15, updated_at=NOW()
          WHERE id = (SELECT id FROM clinic_settings ORDER BY id ASC LIMIT 1)`,
        [
          s.clinicName,
          s.address,
          s.phone,
          s.email,
          s.operatingHoursStart,
          s.operatingHoursEnd,
          s.appointmentDurationMinutes,
          s.patientIdPrefix,
          s.receiptPrefix,
          s.defaultPackageFeePaisa,
          s.sessionTimeoutMinutes,
          s.enforceDuplicateTrxIdCheck,
          s.requireFollowUpReminderAlerts,
          s.backupRetentionDays,
          enforcedMode,
        ],
      );

      for (const u of snapshot.users ?? []) {
        await client.query(
          `INSERT INTO users (id, user_code, name, email, phone, password_hash, role, permissions, is_main_admin, status, last_login, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12)
           ON CONFLICT (id) DO UPDATE SET
             name=EXCLUDED.name, email=EXCLUDED.email, phone=EXCLUDED.phone,
             password_hash=EXCLUDED.password_hash, permissions=EXCLUDED.permissions,
             status=CASE WHEN users.is_main_admin THEN users.status ELSE EXCLUDED.status END,
             role=CASE WHEN users.is_main_admin THEN users.role ELSE EXCLUDED.role END,
             last_login=EXCLUDED.last_login, updated_at=NOW()`,
          [
            u.id,
            u.userCode,
            u.name,
            u.email,
            u.phone,
            u.passwordHash,
            u.role,
            JSON.stringify(u.permissions),
            u.isMainAdmin,
            u.status,
            u.lastLogin,
            u.createdAt,
          ],
        );
      }

      for (const st of snapshot.staff ?? []) {
        await client.query(
          `INSERT INTO staff_profiles (id, staff_code, user_id, name, phone, email, department, designation, joining_date, employment_status, salary_paisa, notes, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [
            st.id,
            st.staffCode,
            st.userId,
            st.name,
            st.phone,
            st.email,
            st.department,
            st.designation,
            st.joiningDate,
            st.employmentStatus,
            st.salaryPaisa ?? 0,
            st.notes,
            st.createdAt,
          ],
        );
      }

      for (const m of snapshot.machines ?? []) {
        await client.query(
          'INSERT INTO eecp_machines (id, code, name, room, status, notes) VALUES ($1,$2,$3,$4,$5,$6)',
          [m.id, m.code, m.name, m.room, m.status, m.notes],
        );
      }

      for (const sem of snapshot.seminars ?? []) {
        await client.query(
          `INSERT INTO seminars (id, seminar_code, title, date, time, venue, speaker, organizer, status, description, created_by, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [
            sem.id,
            sem.seminarCode,
            sem.title,
            sem.date,
            sem.time,
            sem.venue,
            sem.speaker,
            sem.organizer,
            sem.status,
            sem.description,
            sem.createdBy,
            sem.createdAt,
          ],
        );
      }

      for (const p of snapshot.patients ?? []) {
        await client.query(
          `INSERT INTO patients (id, patient_code, full_name, phone, date_of_birth, age, gender, address, area_thana, emergency_contact, registration_date, registration_source, referral_source, assigned_doctor_id, medical_history, existing_conditions, current_medications, allergies, clinical_notes, status, source_lead_id, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)`,
          [
            p.id,
            p.patientCode,
            p.fullName,
            p.phone,
            p.dateOfBirth,
            p.age,
            p.gender,
            p.address,
            p.areaThana,
            p.emergencyContact,
            p.registrationDate,
            p.registrationSource,
            p.referralSource,
            p.assignedDoctorId,
            p.medicalHistory,
            p.existingConditions,
            p.currentMedications,
            p.allergies,
            p.clinicalNotes,
            p.status,
            p.sourceLeadId,
            p.createdAt,
            p.updatedAt,
          ],
        );
      }

      for (const r of snapshot.seminarRegistrations ?? []) {
        await client.query(
          `INSERT INTO seminar_registrations (id, registration_code, seminar_id, full_name, phone, age, gender, area_thana, reported_heart_condition, attendance_status, registration_source, lead_status, follow_up_date, follow_up_notes, assigned_staff_id, converted_patient_id, converted_at, converted_by, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
          [
            r.id,
            r.registrationCode,
            r.seminarId,
            r.fullName,
            r.phone,
            r.age,
            r.gender,
            r.areaThana,
            r.reportedHeartCondition,
            r.attendanceStatus,
            r.registrationSource,
            r.leadStatus,
            r.followUpDate,
            r.followUpNotes,
            r.assignedStaffId,
            r.convertedPatientId,
            r.convertedAt,
            r.convertedBy,
            r.createdAt,
          ],
        );
      }

      for (const act of snapshot.leadActivities ?? []) {
        await client.query(
          `INSERT INTO seminar_lead_activities (id, registration_id, action, notes, staff_id, staff_name, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [act.id, act.registrationId, act.action, act.notes, act.staffId, act.staffName, act.createdAt],
        );
      }

      for (const t of snapshot.treatments ?? []) {
        await client.query(
          `INSERT INTO eecp_treatments (id, treatment_code, patient_id, package_fee_paisa, discount_paisa, net_package_paisa, start_date, expected_completion_date, assigned_doctor_id, status, completed_sessions_count, total_sessions_target, completed_at, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            t.id,
            t.treatmentCode,
            t.patientId,
            t.packageFeePaisa,
            t.discountPaisa,
            t.netPackagePaisa,
            t.startDate,
            t.expectedCompletionDate,
            t.assignedDoctorId,
            t.status,
            t.completedSessionsCount,
            t.totalSessionsTarget,
            t.completedAt,
            t.createdAt,
            t.updatedAt,
          ],
        );
      }

      for (const ses of snapshot.sessions ?? []) {
        await client.query(
          `INSERT INTO eecp_sessions (id, session_code, treatment_id, patient_id, session_number, session_date, start_time, end_time, machine_id, pre_bp, post_bp, pre_pulse, post_pulse, ds_ratio, operator_id, doctor_id, notes, status, appointment_id, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
          [
            ses.id,
            ses.sessionCode,
            ses.treatmentId,
            ses.patientId,
            ses.sessionNumber,
            ses.sessionDate,
            ses.startTime,
            ses.endTime,
            ses.machineId,
            ses.preBp,
            ses.postBp,
            ses.prePulse,
            ses.postPulse,
            ses.dsRatio,
            ses.operatorId,
            ses.doctorId,
            ses.notes,
            ses.status,
            ses.appointmentId,
            ses.createdAt,
            ses.updatedAt,
          ],
        );
      }

      for (const a of snapshot.appointments ?? []) {
        await client.query(
          `INSERT INTO appointments (id, appointment_code, patient_id, treatment_id, machine_id, staff_id, doctor_id, appointment_date, start_time, end_time, duration_minutes, appointment_type, status, notes, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [
            a.id,
            a.appointmentCode,
            a.patientId,
            a.treatmentId,
            a.machineId,
            a.staffId,
            a.doctorId,
            a.appointmentDate,
            a.startTime,
            a.endTime,
            a.durationMinutes,
            a.appointmentType,
            a.status,
            a.notes,
            a.createdAt,
            a.updatedAt,
          ],
        );
      }

      for (const b of snapshot.bankProviders ?? []) {
        await client.query(
          `INSERT INTO bank_providers (id, bank_code, bank_name, account_name, masked_account_number, account_last4, branch, routing_number, account_type, status, notes, created_by, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [
            b.id,
            b.bankCode,
            b.bankName,
            b.accountName,
            b.maskedAccountNumber,
            b.accountLast4,
            b.branch,
            b.routingNumber,
            b.accountType,
            b.status,
            b.notes,
            b.createdBy,
            b.createdAt,
          ],
        );
      }

      for (const m of snapshot.mfsProviders ?? []) {
        await client.query(
          `INSERT INTO mfs_providers (id, provider_code, provider_name, account_name, masked_account_number, account_last4, account_type, status, notes, created_by, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            m.id,
            m.providerCode,
            m.providerName,
            m.accountName,
            m.maskedAccountNumber,
            m.accountLast4,
            m.accountType,
            m.status,
            m.notes,
            m.createdBy,
            m.createdAt,
          ],
        );
      }

      for (const pay of snapshot.payments ?? []) {
        await client.query(
          `INSERT INTO payments (id, payment_code, receipt_number, patient_id, treatment_id, payment_datetime, amount_paisa, payment_method, provider_type, provider_id, provider_snapshot, external_trx_id, masked_sender_account, previous_balance_paisa, remaining_balance_snapshot_paisa, received_by_id, received_by_name, verification_status, verified_by_id, verified_by_name, verified_at, rejection_reason, remarks, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)`,
          [
            pay.id,
            pay.paymentCode,
            pay.receiptNumber,
            pay.patientId,
            pay.treatmentId,
            pay.paymentDatetime,
            pay.amountPaisa,
            pay.paymentMethod,
            pay.providerType,
            pay.providerId,
            pay.providerSnapshot ? JSON.stringify(pay.providerSnapshot) : null,
            pay.externalTrxId,
            pay.maskedSenderAccount,
            pay.previousBalancePaisa,
            pay.remainingBalanceSnapshotPaisa,
            pay.receivedById,
            pay.receivedByName,
            pay.verificationStatus,
            pay.verifiedById,
            pay.verifiedByName,
            pay.verifiedAt,
            pay.rejectionReason,
            pay.remarks,
            pay.createdAt,
          ],
        );
      }

      for (const ins of snapshot.installments ?? []) {
        await client.query(
          `INSERT INTO installment_plans (id, treatment_id, patient_id, installment_number, due_date, amount_paisa, status, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [ins.id, ins.treatmentId, ins.patientId, ins.installmentNumber, ins.dueDate, ins.amountPaisa, ins.status, ins.notes],
        );
      }

      for (const ref of snapshot.refunds ?? []) {
        await client.query(
          `INSERT INTO refunds (id, refund_code, patient_id, treatment_id, payment_id, refund_date, amount_paisa, refund_method, reason, verification_status, verified_by_id, verified_by_name, verified_at, created_by_id, created_by_name, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [
            ref.id,
            ref.refundCode,
            ref.patientId,
            ref.treatmentId,
            ref.paymentId,
            ref.refundDate,
            ref.amountPaisa,
            ref.refundMethod,
            ref.reason,
            ref.verificationStatus,
            ref.verifiedById,
            ref.verifiedByName,
            ref.verifiedAt,
            ref.createdById,
            ref.createdByName,
            ref.createdAt,
          ],
        );
      }

      for (const exp of snapshot.expenses ?? []) {
        await client.query(
          `INSERT INTO expenses (id, expense_code, voucher_number, expense_date, category, description, amount_paisa, payment_method, paid_to, reference, recorded_by_id, recorded_by_name, approved_by_id, approved_by_name, approved_at, status, rejection_reason, notes, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
          [
            exp.id,
            exp.expenseCode,
            exp.voucherNumber,
            exp.expenseDate,
            exp.category,
            exp.description,
            exp.amountPaisa,
            exp.paymentMethod,
            exp.paidTo,
            exp.reference,
            exp.recordedById,
            exp.recordedByName,
            exp.approvedById,
            exp.approvedByName,
            exp.approvedAt,
            exp.status,
            exp.rejectionReason,
            exp.notes,
            exp.createdAt,
          ],
        );
      }

      for (const aud of snapshot.auditLogs ?? []) {
        await client.query(
          `INSERT INTO audit_logs (id, audit_code, timestamp, user_id, user_name, user_role, action, module, record_type, record_id, description, previous_values, new_values, success, reason, ip_address)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14,$15,$16)
           ON CONFLICT (id) DO NOTHING`,
          [
            aud.id,
            aud.auditCode,
            aud.timestamp,
            aud.userId,
            aud.userName,
            aud.userRole,
            aud.action,
            aud.module,
            aud.recordType,
            aud.recordId,
            aud.description,
            aud.previousValues ? JSON.stringify(aud.previousValues) : null,
            aud.newValues ? JSON.stringify(aud.newValues) : null,
            aud.success,
            aud.reason,
            aud.ipAddress,
          ],
        );
      }

      await client.query("UPDATE backups SET status = 'Restored' WHERE id = $1", [backupId]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}
