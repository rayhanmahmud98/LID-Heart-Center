import type { Pool, PoolClient } from 'pg';
import { runPostgresMigrations } from '../../db/migrationRunner.ts';
import { getPostgresPool } from '../../db/pool.ts';
import { computeSha256 } from '../crypto.ts';
import {
  PRODUCTION_DB_UNAVAILABLE_MESSAGE,
  isProductionRuntime,
  resolveRuntimeEnvironment,
} from '../env.ts';
import {
  buildProductionDataset,
  upcastBackupSnapshot,
  type ErpDataset,
  type StoredUserRecord,
} from '../seed/demoData.ts';
import { calculatePaymentDeadlineDate } from '../../shared/eecpRules.ts';
import type { DocumentSequenceType } from '../../shared/documentNumber.ts';
import { normalizePermissions, toCanonicalRole } from '../../shared/rbac.ts';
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

function toIso(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function emptyToNull(val: string | null | undefined): string | null {
  if (!val) return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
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

    let initStep = 'connect';
    this.initPromise = (async () => {
      const client = await this.pool.connect();
      let locked = false;
      let releaseError: Error | undefined;
      try {
        initStep = 'advisory_lock';
        await client.query("SELECT pg_advisory_lock(hashtext('lid_erp_init'))");
        locked = true;
        await runPostgresMigrations(client, {
          onStep: (step) => {
            initStep = step;
          },
        });
        initStep = 'check_clinic_settings';
        const { rows } = await client.query('SELECT COUNT(*)::int AS cnt FROM clinic_settings');
        if (rows[0].cnt === 0) {
          initStep = 'seed_initial_dataset';
          const initial = buildProductionDataset();
          await this.seedDatasetWithClient(client, initial);
        }
        this.initialized = true;
      } catch (err) {
        if ((err as { _connectionCompromised?: boolean } | null)?._connectionCompromised) {
          releaseError = err instanceof Error ? err : new Error(String(err));
        }
        throw err;
      } finally {
        if (locked && !releaseError) {
          await client.query("SELECT pg_advisory_unlock(hashtext('lid_erp_init'))").catch((unlockErr) => {
            console.error(
              'PostgreSQL advisory unlock failed:',
              unlockErr instanceof Error ? unlockErr.stack ?? unlockErr.message : unlockErr,
            );
            releaseError = unlockErr instanceof Error ? unlockErr : new Error(String(unlockErr));
          });
        }
        client.release(releaseError);
      }
    })();

    try {
      await this.initPromise;
    } catch (err) {
      console.error(
        `PostgreSQL initialization failed during step "${initStep}":`,
        err instanceof Error ? err.stack ?? err.message : err,
      );
      this.initPromise = null;
      throw err;
    }
  }

  private async insertFullDatasetRows(
    client: PoolClient,
    rawData: ErpDataset,
    options: { skipSettings?: boolean; includeBackups?: boolean } = {},
  ): Promise<void> {
    const data = upcastBackupSnapshot(rawData);
    const s = data.settings;
    const enforcedMode = isProductionRuntime() ? 'production' : s.environmentMode;

    if (!options.skipSettings) {
      await client.query(
        `INSERT INTO clinic_settings (
          clinic_name, address, phone, email, currency, currency_symbol, timezone,
          operating_hours_start, operating_hours_end, appointment_duration_minutes,
          patient_id_prefix, receipt_prefix, default_package_fee_paisa,
          max_sessions_per_package, default_session_durations, payment_deadline_days, free_consultation_days,
          session_timeout_minutes, enforce_duplicate_trx_id_check,
          require_follow_up_reminder_alerts, backup_retention_days, environment_mode,
          logo_url, voucher_prefix, receipt_header_subtitle, receipt_footer_text,
          voucher_footer_text, default_print_mode, receipt_signature_label,
          voucher_prepared_label, voucher_received_label, voucher_approved_label
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32)`,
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
          JSON.stringify(s.defaultSessionDurations ?? { session1: 20, session2: 40, session3Plus: 60 }),
          s.paymentDeadlineDays ?? 45,
          s.freeConsultationDays ?? 30,
          s.sessionTimeoutMinutes,
          s.enforceDuplicateTrxIdCheck,
          s.requireFollowUpReminderAlerts,
          s.backupRetentionDays,
          enforcedMode,
          s.logoUrl ?? '',
          s.voucherPrefix ?? 'VCH',
          s.receiptHeaderSubtitle ?? 'Non-Invasive Cardiology & EECP Center',
          s.receiptFooterText ?? 'Thank you for your payment. Please keep this official cash receipt for your records.',
          s.voucherFooterText ?? 'Official clinic disbursement voucher. Attach supporting bills/invoices to the Audit Copy.',
          s.defaultPrintMode ?? 'a4-dual',
          s.receiptSignatureLabel ?? 'Authorized Signature & Seal',
          s.voucherPreparedLabel ?? 'PREPARED BY',
          s.voucherReceivedLabel ?? 'RECEIVED BY',
          s.voucherApprovedLabel ?? 'APPROVED BY',
        ],
      );
    }

    for (const u of data.users) {
      const canonicalRole = toCanonicalRole(u.role);
      const legacyRole = u.legacyRole ?? (u.role !== canonicalRole ? u.role : null);
      await client.query(
        `INSERT INTO users (
           id, user_code, name, email, phone, password_hash, role, legacy_role, permissions,
           is_main_admin, status, date_of_birth, gender, address, area_location,
           emergency_contact_name, emergency_contact_phone, profile_photo_path,
           profile_photo_mime, profile_photo_updated_at, must_change_password, email_verified_at,
           permission_version, last_login, created_at
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)
         ON CONFLICT (id) DO UPDATE SET
           name=EXCLUDED.name, email=EXCLUDED.email, phone=EXCLUDED.phone,
           password_hash=EXCLUDED.password_hash, permissions=EXCLUDED.permissions,
           legacy_role=EXCLUDED.legacy_role,
           date_of_birth=EXCLUDED.date_of_birth,
           gender=EXCLUDED.gender,
           address=EXCLUDED.address,
           area_location=EXCLUDED.area_location,
           emergency_contact_name=EXCLUDED.emergency_contact_name,
           emergency_contact_phone=EXCLUDED.emergency_contact_phone,
           profile_photo_path=EXCLUDED.profile_photo_path,
           profile_photo_mime=EXCLUDED.profile_photo_mime,
           profile_photo_updated_at=EXCLUDED.profile_photo_updated_at,
           must_change_password=EXCLUDED.must_change_password,
           email_verified_at=EXCLUDED.email_verified_at,
           permission_version=GREATEST(users.permission_version, EXCLUDED.permission_version),
           status=CASE WHEN users.is_main_admin OR users.role = 'SUPER_ADMIN' THEN users.status ELSE EXCLUDED.status END,
           role=CASE WHEN users.is_main_admin OR users.role = 'SUPER_ADMIN' THEN users.role ELSE EXCLUDED.role END,
           last_login=EXCLUDED.last_login, updated_at=NOW()`,
        [
          u.id,
          u.userCode,
          u.name,
          u.email,
          u.phone,
          u.passwordHash,
          canonicalRole,
          legacyRole,
          JSON.stringify(u.permissions),
          u.isMainAdmin,
          u.status,
          u.dateOfBirth ?? null,
          u.gender ?? '',
          u.address ?? '',
          u.areaLocation ?? '',
          u.emergencyContactName ?? '',
          u.emergencyContactPhone ?? '',
          u.profilePhotoPath ?? null,
          u.profilePhotoMime ?? null,
          u.profilePhotoUpdatedAt ?? null,
          Boolean(u.mustChangePassword),
          u.emailVerifiedAt ?? null,
          u.permissionVersion ?? 1,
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

    for (const cab of data.cabins) {
      await client.query(
        `INSERT INTO cabins (id, cabin_number, cabin_name, cabin_type, status, notes, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (id) DO NOTHING`,
        [cab.id, cab.cabinNumber, cab.cabinName, cab.cabinType, cab.status, cab.notes, cab.createdAt, cab.updatedAt],
      );
    }

    for (const doc of data.doctors) {
      await client.query(
        `INSERT INTO doctors (id, doctor_code, staff_profile_id, legacy_staff_id, name, phone, specialization, qualification, bmdc_number, working_days, working_hours, consultation_fee_paisa, renewal_fee_paisa, availability, default_cabin_id, status, notes, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
         ON CONFLICT (id) DO NOTHING`,
        [
          doc.id,
          doc.doctorCode,
          doc.staffProfileId,
          doc.legacyStaffId,
          doc.name,
          doc.phone,
          doc.specialization,
          doc.qualification ?? '',
          doc.bmdcNumber ?? '',
          doc.workingDays ?? '',
          doc.workingHours ?? '',
          doc.consultationFeePaisa,
          doc.renewalFeePaisa,
          doc.availability,
          doc.defaultCabinId,
          doc.status,
          doc.notes,
          doc.createdAt,
          doc.updatedAt,
        ],
      );
    }

    for (const cat of data.expenseCategories) {
      await client.query(
        `INSERT INTO expense_categories (id, code, name, description, is_system, status, created_by, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (name) DO NOTHING`,
        [cat.id, cat.code, cat.name, cat.description, cat.isSystem, cat.status, cat.createdBy, cat.createdAt, cat.updatedAt],
      );
    }

    for (const m of data.machines) {
      await client.query(
        `INSERT INTO eecp_machines (id, code, name, room, cabin_id, model, serial_number, status, notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [m.id, m.code, m.name, m.room, m.cabinId ?? null, m.model ?? '', m.serialNumber ?? '', m.status, m.notes],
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
        `INSERT INTO patients (id, patient_code, full_name, phone, date_of_birth, age, gender, address, area_thana, emergency_contact, registration_date, registration_source, referral_source, assigned_doctor_id, assigned_doctor_record_id, first_consultation_date, medical_history, existing_conditions, current_medications, allergies, clinical_notes, status, source_lead_id, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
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
          p.assignedDoctorRecordId ?? null,
          p.firstConsultationDate ?? null,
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
      const deadline = t.paymentDeadlineDate ?? calculatePaymentDeadlineDate(t.startDate);
      await client.query(
        `INSERT INTO eecp_treatments (id, treatment_code, patient_id, package_fee_paisa, discount_paisa, net_package_paisa, start_date, expected_completion_date, assigned_doctor_id, doctor_id, protocol_version, payment_deadline_date, original_payment_deadline_date, status, completed_sessions_count, total_sessions_target, completed_at, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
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
          t.doctorId ?? null,
          t.protocolVersion ?? (t.totalSessionsTarget >= 36 ? 2 : 1),
          deadline,
          t.originalPaymentDeadlineDate ?? deadline,
          t.status,
          t.completedSessionsCount,
          t.totalSessionsTarget,
          t.completedAt,
          t.createdAt,
          t.updatedAt,
        ],
      );
    }

    for (const se of data.serviceEnrollments) {
      await client.query(
        `INSERT INTO service_enrollments (id, enrollment_code, patient_id, service_type, legacy_treatment_id, assigned_doctor_id, legacy_doctor_staff_id, package_fee_paisa, discount_paisa, net_package_paisa, start_date, expected_completion_date, payment_deadline_date, original_payment_deadline_date, payment_deadline_extended_at, payment_deadline_extension_reason, payment_deadline_extended_by, target_sessions, completed_sessions_count, protocol_version, status, notes, completed_at, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
        [
          se.id,
          se.enrollmentCode,
          se.patientId,
          se.serviceType,
          se.legacyTreatmentId,
          se.assignedDoctorId,
          se.legacyDoctorStaffId,
          se.packageFeePaisa,
          se.discountPaisa,
          se.netPackagePaisa,
          se.startDate,
          se.expectedCompletionDate,
          se.paymentDeadlineDate,
          se.originalPaymentDeadlineDate,
          se.paymentDeadlineExtendedAt,
          se.paymentDeadlineExtensionReason,
          se.paymentDeadlineExtendedBy,
          se.targetSessions,
          se.completedSessionsCount,
          se.protocolVersion,
          se.status,
          se.notes,
          se.completedAt,
          se.createdAt,
          se.updatedAt,
        ],
      );
      if (se.legacyTreatmentId) {
        await client.query(
          `UPDATE eecp_treatments SET service_enrollment_id = $2 WHERE id = $1`,
          [se.legacyTreatmentId, se.id],
        );
      }
    }

    for (const ses of data.sessions) {
      await client.query(
        `INSERT INTO eecp_sessions (id, session_code, treatment_id, patient_id, session_number, session_date, start_time, end_time, machine_id, protocol_version, expected_duration_minutes, pre_bp, post_bp, pre_pulse, post_pulse, ds_ratio, operator_id, doctor_id, doctor_record_id, notes, status, appointment_id, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)`,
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
          ses.protocolVersion ?? 1,
          ses.expectedDurationMinutes ?? 60,
          ses.preBp,
          ses.postBp,
          ses.prePulse,
          ses.postPulse,
          ses.dsRatio,
          ses.operatorId,
          ses.doctorId,
          ses.doctorRecordId ?? null,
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
        `INSERT INTO appointments (id, appointment_code, patient_id, treatment_id, service_enrollment_id, machine_id, cabin_id, staff_id, doctor_id, doctor_record_id, appointment_date, start_time, end_time, duration_minutes, appointment_type, service_type, session_number, fee_policy_applied, consultation_fee_paisa, fee_waived, fee_waiver_reason, status, notes, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
        [
          a.id,
          a.appointmentCode,
          a.patientId,
          emptyToNull(a.treatmentId),
          emptyToNull(a.serviceEnrollmentId),
          emptyToNull(a.machineId),
          emptyToNull(a.cabinId),
          a.staffId,
          a.doctorId,
          emptyToNull(a.doctorRecordId),
          a.appointmentDate,
          a.startTime,
          a.endTime,
          a.durationMinutes,
          a.appointmentType,
          a.serviceType ?? null,
          a.sessionNumber ?? null,
          a.feePolicyApplied ?? null,
          a.consultationFeePaisa ?? 0,
          a.feeWaived ?? false,
          a.feeWaiverReason ?? '',
          a.status,
          a.notes,
          a.createdAt,
          a.updatedAt,
        ],
      );
    }

    for (const ds of data.detoxSessions) {
      await client.query(
        `INSERT INTO detox_sessions (id, session_code, enrollment_id, patient_id, session_number, session_date, start_time, end_time, cabin_id, doctor_id, staff_id, detox_regimen, vitals_notes, notes, status, appointment_id, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
        [
          ds.id,
          ds.sessionCode,
          ds.enrollmentId,
          ds.patientId,
          ds.sessionNumber,
          ds.sessionDate,
          ds.startTime,
          ds.endTime,
          ds.cabinId,
          ds.doctorId,
          ds.staffId,
          ds.detoxRegimen,
          ds.vitalsNotes,
          ds.notes,
          ds.status,
          ds.appointmentId,
          ds.createdAt,
          ds.updatedAt,
        ],
      );
    }

    for (const dc of data.dietCards) {
      await client.query(
        `INSERT INTO diet_cards (id, card_code, enrollment_id, patient_id, assigned_doctor_id, title, start_date, review_date, end_date, meal_plan, dietary_restrictions, clinical_goals, status, notes, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15,$16)`,
        [
          dc.id,
          dc.cardCode,
          dc.enrollmentId,
          dc.patientId,
          dc.assignedDoctorId,
          dc.title,
          dc.startDate,
          dc.reviewDate,
          dc.endDate,
          JSON.stringify(dc.mealPlan ?? {}),
          dc.dietaryRestrictions,
          dc.clinicalGoals,
          dc.status,
          dc.notes,
          dc.createdAt,
          dc.updatedAt,
        ],
      );
    }

    for (const dl of data.dietDailyLogs) {
      await client.query(
        `INSERT INTO diet_daily_logs (id, diet_card_id, enrollment_id, patient_id, log_date, adherence_status, meals_summary, weight_kg_tenths, bp_reading, symptoms_notes, notes, recorded_by_id, recorded_by_name, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [
          dl.id,
          dl.dietCardId,
          dl.enrollmentId,
          dl.patientId,
          dl.logDate,
          dl.adherenceStatus,
          JSON.stringify(dl.mealsSummary ?? {}),
          dl.weightKgTenths,
          dl.bpReading,
          dl.symptomsNotes,
          dl.notes,
          dl.recordedById,
          dl.recordedByName,
          dl.createdAt,
          dl.updatedAt,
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
        `INSERT INTO payments (id, payment_code, receipt_number, patient_id, treatment_id, service_enrollment_id, service_type, appointment_id, payment_datetime, amount_paisa, payment_method, provider_type, provider_id, provider_snapshot, external_trx_id, masked_sender_account, previous_balance_paisa, remaining_balance_snapshot_paisa, received_by_id, received_by_name, received_by_code, referring_doctor_name, print_count, last_printed_at, verification_status, verified_by_id, verified_by_name, verified_at, rejection_reason, remarks, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31)`,
        [
          pay.id,
          pay.paymentCode,
          pay.receiptNumber,
          pay.patientId,
          emptyToNull(pay.treatmentId),
          emptyToNull(pay.serviceEnrollmentId) ?? emptyToNull(pay.treatmentId),
          pay.serviceType ?? 'EECP',
          emptyToNull(pay.appointmentId),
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
          pay.receivedByCode ?? null,
          pay.referringDoctorName ?? '',
          pay.printCount ?? 0,
          pay.lastPrintedAt ?? null,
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
        `INSERT INTO installment_plans (id, treatment_id, service_enrollment_id, patient_id, installment_number, due_date, amount_paisa, is_legacy, status, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          ins.id,
          emptyToNull(ins.treatmentId),
          emptyToNull(ins.serviceEnrollmentId) ?? emptyToNull(ins.treatmentId),
          ins.patientId,
          ins.installmentNumber,
          ins.dueDate,
          ins.amountPaisa,
          ins.isLegacy ?? true,
          ins.status,
          ins.notes,
        ],
      );
    }

    for (const ref of data.refunds) {
      await client.query(
        `INSERT INTO refunds (id, refund_code, patient_id, treatment_id, service_enrollment_id, service_type, appointment_id, payment_id, refund_date, amount_paisa, refund_method, reason, verification_status, verified_by_id, verified_by_name, verified_at, created_by_id, created_by_name, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
        [
          ref.id,
          ref.refundCode,
          ref.patientId,
          emptyToNull(ref.treatmentId),
          emptyToNull(ref.serviceEnrollmentId) ?? emptyToNull(ref.treatmentId),
          ref.serviceType ?? 'EECP',
          emptyToNull(ref.appointmentId),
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
      const catId =
        exp.categoryId ??
        data.expenseCategories.find((c) => c.name.toLowerCase() === String(exp.category).toLowerCase())?.id ??
        data.expenseCategories[data.expenseCategories.length - 1]?.id;
      await client.query(
        `INSERT INTO expenses (id, expense_code, voucher_number, expense_date, category, category_id, description, amount_paisa, payment_method, cash_source, paid_to, payee_phone, reference, recorded_by_id, recorded_by_name, recorded_by_code, print_count, last_printed_at, approved_by_id, approved_by_name, approved_at, status, rejection_reason, notes, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
        [
          exp.id,
          exp.expenseCode,
          exp.voucherNumber,
          exp.expenseDate,
          exp.category,
          catId,
          exp.description,
          exp.amountPaisa,
          exp.paymentMethod,
          exp.cashSource ?? 'Counter Cash',
          exp.paidTo,
          exp.payeePhone ?? '',
          exp.reference,
          exp.recordedById,
          exp.recordedByName,
          exp.recordedByCode ?? null,
          exp.printCount ?? 0,
          exp.lastPrintedAt ?? null,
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

    if (options.includeBackups) {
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
    }
  }

  private async seedDatasetWithClient(client: PoolClient, data: ErpDataset): Promise<void> {
    await client.query('BEGIN');
    try {
      await this.insertFullDatasetRows(client, data, {
        skipSettings: false,
        includeBackups: true,
      });
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
  }

  async getStorageStatus(): Promise<StorageStatus> {
    const runtimeEnvironment = resolveRuntimeEnvironment();
    try {
      await this.ensureInitialized();
      const res = await this.pool.query('SELECT environment_mode FROM clinic_settings LIMIT 1');
      const envMode =
        runtimeEnvironment === 'production' || res.rows[0]?.environment_mode === 'production'
          ? 'production'
          : 'demo';
      return {
        mode: 'postgresql',
        postgresConfigured: true,
        postgresConnected: true,
        runtimeEnvironment,
        environmentMode: envMode,
        notice:
          runtimeEnvironment === 'production'
            ? 'Connected to PostgreSQL.'
            : `Connected to PostgreSQL (${runtimeEnvironment} environment).`,
      };
    } catch (err) {
      console.error(
        'PostgreSQL connection/initialization failed:',
        err instanceof Error ? err.stack ?? err.message : err,
      );

      return {
        mode: 'postgresql',
        postgresConfigured: true,
        postgresConnected: false,
        runtimeEnvironment,
        environmentMode: runtimeEnvironment === 'production' ? 'production' : 'demo',
        notice:
          runtimeEnvironment === 'production'
            ? PRODUCTION_DB_UNAVAILABLE_MESSAGE
            : 'PostgreSQL is configured but currently unreachable.',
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
    const canonicalRole = toCanonicalRole(String(r.role ?? 'EMPLOYEE'));
    const rawPerms = (r.permissions as string[] | undefined) ?? [];
    return {
      id: String(r.id),
      userCode: String(r.user_code),
      name: String(r.name),
      email: String(r.email),
      phone: String(r.phone),
      passwordHash: String(r.password_hash),
      role: canonicalRole,
      legacyRole: (r.legacy_role as string | null) ?? null,
      permissions: normalizePermissions(rawPerms, canonicalRole),
      isMainAdmin: Boolean(r.is_main_admin),
      status: r.status as StoredUserRecord['status'],
      dateOfBirth: (r.date_of_birth as string | null) ?? null,
      gender: ((r.gender as string | undefined) ?? '') as StoredUserRecord['gender'],
      address: String(r.address ?? ''),
      areaLocation: String(r.area_location ?? ''),
      emergencyContactName: String(r.emergency_contact_name ?? ''),
      emergencyContactPhone: String(r.emergency_contact_phone ?? ''),
      profilePhotoPath: (r.profile_photo_path as string | null) ?? null,
      profilePhotoMime: (r.profile_photo_mime as string | null) ?? null,
      profilePhotoUpdatedAt: r.profile_photo_updated_at ? toIso(r.profile_photo_updated_at) : null,
      mustChangePassword: Boolean(r.must_change_password),
      emailVerifiedAt: r.email_verified_at ? toIso(r.email_verified_at) : null,
      permissionVersion: Number(r.permission_version ?? 1),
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
          maxSessionsPerPackage: r.max_sessions_per_package === 36 ? 36 : 35,
          defaultSessionDurations: r.default_session_durations ?? {
            session1: 20,
            session2: 40,
            session3Plus: 60,
          },
          paymentDeadlineDays: r.payment_deadline_days ?? 45,
          freeConsultationDays: r.free_consultation_days ?? 30,
          sessionTimeoutMinutes: r.session_timeout_minutes,
          enforceDuplicateTrxIdCheck: r.enforce_duplicate_trx_id_check,
          requireFollowUpReminderAlerts: r.require_follow_up_reminder_alerts,
          backupRetentionDays: r.backup_retention_days,
          environmentMode: isProductionRuntime() ? 'production' : r.environment_mode,
          logoUrl: r.logo_url ?? '',
          voucherPrefix: r.voucher_prefix ?? 'VCH',
          receiptHeaderSubtitle: r.receipt_header_subtitle ?? 'Non-Invasive Cardiology & EECP Center',
          receiptFooterText:
            r.receipt_footer_text ??
            'Thank you for your payment. Please keep this official cash receipt for your records.',
          voucherFooterText:
            r.voucher_footer_text ??
            'Official clinic disbursement voucher. Attach supporting bills/invoices to the Audit Copy.',
          defaultPrintMode: r.default_print_mode === 'a5-single' ? 'a5-single' : 'a4-dual',
          receiptSignatureLabel: r.receipt_signature_label ?? 'Authorized Signature & Seal',
          voucherPreparedLabel: r.voucher_prepared_label ?? 'PREPARED BY',
          voucherReceivedLabel: r.voucher_received_label ?? 'RECEIVED BY',
          voucherApprovedLabel: r.voucher_approved_label ?? 'APPROVED BY',
        };
      },
      updateSettings: async (next) => {
        const enforcedMode = isProductionRuntime() ? 'production' : next.environmentMode;
        await client.query(
          `UPDATE clinic_settings SET
            clinic_name=$1, address=$2, phone=$3, email=$4, operating_hours_start=$5,
            operating_hours_end=$6, appointment_duration_minutes=$7, patient_id_prefix=$8,
            receipt_prefix=$9, default_package_fee_paisa=$10, max_sessions_per_package=$11,
            default_session_durations=$12::jsonb, payment_deadline_days=$13, free_consultation_days=$14,
            session_timeout_minutes=$15, enforce_duplicate_trx_id_check=$16,
            require_follow_up_reminder_alerts=$17, backup_retention_days=$18,
            environment_mode=$19, logo_url=$20, voucher_prefix=$21, receipt_header_subtitle=$22,
            receipt_footer_text=$23, voucher_footer_text=$24, default_print_mode=$25,
            receipt_signature_label=$26, voucher_prepared_label=$27, voucher_received_label=$28,
            voucher_approved_label=$29, updated_at=NOW()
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
            next.maxSessionsPerPackage,
            JSON.stringify(
              next.defaultSessionDurations ?? { session1: 20, session2: 40, session3Plus: 60 },
            ),
            next.paymentDeadlineDays ?? 45,
            next.freeConsultationDays ?? 30,
            next.sessionTimeoutMinutes,
            next.enforceDuplicateTrxIdCheck,
            next.requireFollowUpReminderAlerts,
            next.backupRetentionDays,
            enforcedMode,
            next.logoUrl ?? '',
            next.voucherPrefix ?? 'VCH',
            next.receiptHeaderSubtitle ?? 'Non-Invasive Cardiology & EECP Center',
            next.receiptFooterText ??
              'Thank you for your payment. Please keep this official cash receipt for your records.',
            next.voucherFooterText ??
              'Official clinic disbursement voucher. Attach supporting bills/invoices to the Audit Copy.',
            next.defaultPrintMode ?? 'a4-dual',
            next.receiptSignatureLabel ?? 'Authorized Signature & Seal',
            next.voucherPreparedLabel ?? 'PREPARED BY',
            next.voucherReceivedLabel ?? 'RECEIVED BY',
            next.voucherApprovedLabel ?? 'APPROVED BY',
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
      acquireSuperAdminSetupLock: async () => {
        await client.query("SELECT pg_advisory_xact_lock(hashtext('lid_super_admin_setup'))");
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
        const canonicalRole = toCanonicalRole(u.role);
        const legacyRole = u.legacyRole ?? (u.role !== canonicalRole ? u.role : null);
        await client.query(
          `INSERT INTO users (
             id, user_code, name, email, phone, password_hash, role, legacy_role, permissions,
             is_main_admin, status, date_of_birth, gender, address, area_location,
             emergency_contact_name, emergency_contact_phone, profile_photo_path,
             profile_photo_mime, profile_photo_updated_at, must_change_password, email_verified_at,
             permission_version, last_login, created_at
           )
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
          [
            u.id,
            u.userCode,
            u.name,
            u.email,
            u.phone,
            u.passwordHash,
            canonicalRole,
            legacyRole,
            JSON.stringify(u.permissions),
            u.isMainAdmin,
            u.status,
            u.dateOfBirth ?? null,
            u.gender ?? '',
            u.address ?? '',
            u.areaLocation ?? '',
            u.emergencyContactName ?? '',
            u.emergencyContactPhone ?? '',
            u.profilePhotoPath ?? null,
            u.profilePhotoMime ?? null,
            u.profilePhotoUpdatedAt ?? null,
            Boolean(u.mustChangePassword),
            u.emailVerifiedAt ?? null,
            u.permissionVersion ?? 1,
            u.lastLogin,
            u.createdAt,
          ],
        );
      },
      updateUser: async (u) => {
        const canonicalRole = toCanonicalRole(u.role);
        const legacyRole = u.legacyRole ?? (u.role !== canonicalRole ? u.role : null);
        await client.query(
          `UPDATE users SET
             name=$2, email=$3, phone=$4, password_hash=$5, role=$6,
             legacy_role=COALESCE($7, legacy_role), permissions=$8::jsonb, status=$9,
             date_of_birth=$10, gender=$11, address=$12, area_location=$13,
             emergency_contact_name=$14, emergency_contact_phone=$15,
             profile_photo_path=$16, profile_photo_mime=$17, profile_photo_updated_at=$18,
             must_change_password=$19, email_verified_at=$20,
             permission_version=$21, last_login=$22, updated_at=NOW()
           WHERE id=$1`,
          [
            u.id,
            u.name,
            u.email,
            u.phone,
            u.passwordHash,
            canonicalRole,
            legacyRole,
            JSON.stringify(u.permissions),
            u.status,
            u.dateOfBirth ?? null,
            u.gender ?? '',
            u.address ?? '',
            u.areaLocation ?? '',
            u.emergencyContactName ?? '',
            u.emergencyContactPhone ?? '',
            u.profilePhotoPath ?? null,
            u.profilePhotoMime ?? null,
            u.profilePhotoUpdatedAt ?? null,
            Boolean(u.mustChangePassword),
            u.emailVerifiedAt ?? null,
            u.permissionVersion ?? 1,
            u.lastLogin,
          ],
        );
      },
      claimInitialMainAdmin: async ({ id, email, name, phone, passwordHash, lastLogin }) => {
        const { rows } = await client.query(
          `UPDATE users SET
             email = $2,
             name = COALESCE($3, name),
             phone = COALESCE($4, phone),
             password_hash = $5,
             must_change_password = FALSE,
             last_login = $6,
             updated_at = NOW()
           WHERE id = $1
             AND is_main_admin = TRUE
             AND role = 'SUPER_ADMIN'
             AND status = 'Active'
             AND (password_hash IS NULL OR password_hash = '')
           RETURNING *`,
          [id, email, name, phone, passwordHash, lastLogin],
        );
        return rows[0] ? this.mapUser(rows[0]) : null;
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

      listCabins: async (): Promise<Cabin[]> => {
        const { rows } = await client.query('SELECT * FROM cabins ORDER BY cabin_number ASC');
        return rows.map((r) => ({
          id: r.id,
          cabinNumber: r.cabin_number,
          cabinName: r.cabin_name,
          cabinType: r.cabin_type,
          status: r.status,
          notes: r.notes,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        }));
      },
      findCabinById: async (id): Promise<Cabin | null> => {
        const { rows } = await client.query('SELECT * FROM cabins WHERE id=$1 FOR UPDATE', [id]);
        if (!rows[0]) return null;
        const r = rows[0];
        return {
          id: r.id,
          cabinNumber: r.cabin_number,
          cabinName: r.cabin_name,
          cabinType: r.cabin_type,
          status: r.status,
          notes: r.notes,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        };
      },
      insertCabin: async (c) => {
        await client.query(
          `INSERT INTO cabins (id, cabin_number, cabin_name, cabin_type, status, notes, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [c.id, c.cabinNumber, c.cabinName, c.cabinType, c.status, c.notes, c.createdAt, c.updatedAt],
        );
      },
      updateCabin: async (c) => {
        await client.query(
          `UPDATE cabins SET cabin_number=$2, cabin_name=$3, cabin_type=$4, status=$5, notes=$6, updated_at=NOW() WHERE id=$1`,
          [c.id, c.cabinNumber, c.cabinName, c.cabinType, c.status, c.notes],
        );
      },
      deleteCabin: async (id) => {
        await client.query('DELETE FROM cabins WHERE id=$1', [id]);
      },

      listDoctors: async (): Promise<Doctor[]> => {
        const { rows } = await client.query('SELECT * FROM doctors ORDER BY doctor_code ASC');
        return rows.map((r) => ({
          id: r.id,
          doctorCode: r.doctor_code,
          staffProfileId: r.staff_profile_id,
          legacyStaffId: r.legacy_staff_id,
          name: r.name,
          phone: r.phone,
          specialization: r.specialization,
          qualification: r.qualification ?? '',
          bmdcNumber: r.bmdc_number ?? '',
          workingDays: r.working_days ?? '',
          workingHours: r.working_hours ?? '',
          consultationFeePaisa: r.consultation_fee_paisa,
          renewalFeePaisa: r.renewal_fee_paisa,
          availability: r.availability,
          defaultCabinId: r.default_cabin_id,
          status: r.status,
          notes: r.notes,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        }));
      },
      findDoctorById: async (id): Promise<Doctor | null> => {
        const { rows } = await client.query('SELECT * FROM doctors WHERE id=$1 FOR UPDATE', [id]);
        if (!rows[0]) return null;
        const r = rows[0];
        return {
          id: r.id,
          doctorCode: r.doctor_code,
          staffProfileId: r.staff_profile_id,
          legacyStaffId: r.legacy_staff_id,
          name: r.name,
          phone: r.phone,
          specialization: r.specialization,
          qualification: r.qualification ?? '',
          bmdcNumber: r.bmdc_number ?? '',
          workingDays: r.working_days ?? '',
          workingHours: r.working_hours ?? '',
          consultationFeePaisa: r.consultation_fee_paisa,
          renewalFeePaisa: r.renewal_fee_paisa,
          availability: r.availability,
          defaultCabinId: r.default_cabin_id,
          status: r.status,
          notes: r.notes,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        };
      },
      findDoctorByLegacyStaffId: async (staffId): Promise<Doctor | null> => {
        const { rows } = await client.query(
          'SELECT * FROM doctors WHERE legacy_staff_id=$1 OR staff_profile_id=$1 LIMIT 1',
          [staffId],
        );
        if (!rows[0]) return null;
        const r = rows[0];
        return {
          id: r.id,
          doctorCode: r.doctor_code,
          staffProfileId: r.staff_profile_id,
          legacyStaffId: r.legacy_staff_id,
          name: r.name,
          phone: r.phone,
          specialization: r.specialization,
          qualification: r.qualification ?? '',
          bmdcNumber: r.bmdc_number ?? '',
          workingDays: r.working_days ?? '',
          workingHours: r.working_hours ?? '',
          consultationFeePaisa: r.consultation_fee_paisa,
          renewalFeePaisa: r.renewal_fee_paisa,
          availability: r.availability,
          defaultCabinId: r.default_cabin_id,
          status: r.status,
          notes: r.notes,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        };
      },
      insertDoctor: async (d) => {
        await client.query(
          `INSERT INTO doctors (id, doctor_code, staff_profile_id, legacy_staff_id, name, phone, specialization, qualification, bmdc_number, working_days, working_hours, consultation_fee_paisa, renewal_fee_paisa, availability, default_cabin_id, status, notes, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
          [
            d.id,
            d.doctorCode,
            d.staffProfileId,
            d.legacyStaffId,
            d.name,
            d.phone,
            d.specialization,
            d.qualification ?? '',
            d.bmdcNumber ?? '',
            d.workingDays ?? '',
            d.workingHours ?? '',
            d.consultationFeePaisa,
            d.renewalFeePaisa,
            d.availability,
            d.defaultCabinId,
            d.status,
            d.notes,
            d.createdAt,
            d.updatedAt,
          ],
        );
      },
      updateDoctor: async (d) => {
        await client.query(
          `UPDATE doctors SET name=$2, phone=$3, specialization=$4, qualification=$5, bmdc_number=$6, working_days=$7, working_hours=$8, consultation_fee_paisa=$9, renewal_fee_paisa=$10, availability=$11, default_cabin_id=$12, status=$13, notes=$14, staff_profile_id=$15, updated_at=NOW() WHERE id=$1`,
          [
            d.id,
            d.name,
            d.phone,
            d.specialization,
            d.qualification ?? '',
            d.bmdcNumber ?? '',
            d.workingDays ?? '',
            d.workingHours ?? '',
            d.consultationFeePaisa,
            d.renewalFeePaisa,
            d.availability,
            d.defaultCabinId,
            d.status,
            d.notes,
            d.staffProfileId,
          ],
        );
      },
      deleteDoctor: async (id) => {
        await client.query('DELETE FROM doctors WHERE id=$1', [id]);
      },

      listExpenseCategories: async (): Promise<ExpenseCategoryRecord[]> => {
        const { rows } = await client.query('SELECT * FROM expense_categories ORDER BY code ASC');
        return rows.map((r) => ({
          id: r.id,
          code: r.code,
          name: r.name,
          description: r.description,
          isSystem: r.is_system,
          status: r.status,
          createdBy: r.created_by,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        }));
      },
      findExpenseCategoryById: async (id): Promise<ExpenseCategoryRecord | null> => {
        const { rows } = await client.query(
          'SELECT * FROM expense_categories WHERE id=$1 FOR UPDATE',
          [id],
        );
        if (!rows[0]) return null;
        const r = rows[0];
        return {
          id: r.id,
          code: r.code,
          name: r.name,
          description: r.description,
          isSystem: r.is_system,
          status: r.status,
          createdBy: r.created_by,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        };
      },
      findExpenseCategoryByName: async (name): Promise<ExpenseCategoryRecord | null> => {
        const { rows } = await client.query(
          'SELECT * FROM expense_categories WHERE LOWER(name) = LOWER($1) LIMIT 1',
          [name.trim()],
        );
        if (!rows[0]) return null;
        const r = rows[0];
        return {
          id: r.id,
          code: r.code,
          name: r.name,
          description: r.description,
          isSystem: r.is_system,
          status: r.status,
          createdBy: r.created_by,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        };
      },
      insertExpenseCategory: async (cat) => {
        await client.query(
          `INSERT INTO expense_categories (id, code, name, description, is_system, status, created_by, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [cat.id, cat.code, cat.name, cat.description, cat.isSystem, cat.status, cat.createdBy, cat.createdAt, cat.updatedAt],
        );
      },
      updateExpenseCategory: async (cat) => {
        await client.query(
          `UPDATE expense_categories SET name=$2, description=$3, status=$4, updated_at=NOW() WHERE id=$1`,
          [cat.id, cat.name, cat.description, cat.status],
        );
      },
      deleteExpenseCategory: async (id) => {
        const { rows } = await client.query(
          'SELECT COUNT(*)::int AS cnt FROM expenses WHERE category_id=$1',
          [id],
        );
        if (rows[0]?.cnt > 0) {
          throw new Error(
            'Cannot delete expense category because historical expense records reference it.',
          );
        }
        await client.query('DELETE FROM expense_categories WHERE id=$1', [id]);
      },

      listMachines: async () => {
        const { rows } = await client.query('SELECT * FROM eecp_machines ORDER BY code ASC');
        return rows.map((r) => ({
          id: r.id,
          code: r.code,
          name: r.name,
          room: r.room,
          cabinId: r.cabin_id ?? null,
          model: r.model ?? '',
          serialNumber: r.serial_number ?? '',
          status: r.status,
          notes: r.notes,
          updatedAt: r.updated_at ? toIso(r.updated_at) : undefined,
        }));
      },
      findMachineById: async (id) => {
        const { rows } = await client.query('SELECT * FROM eecp_machines WHERE id=$1 FOR UPDATE', [id]);
        if (!rows[0]) return null;
        const r = rows[0];
        return {
          id: r.id,
          code: r.code,
          name: r.name,
          room: r.room,
          cabinId: r.cabin_id ?? null,
          model: r.model ?? '',
          serialNumber: r.serial_number ?? '',
          status: r.status,
          notes: r.notes,
          updatedAt: r.updated_at ? toIso(r.updated_at) : undefined,
        };
      },
      insertMachine: async (m) => {
        await client.query(
          `INSERT INTO eecp_machines (id, code, name, room, cabin_id, model, serial_number, status, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [m.id, m.code, m.name, m.room, m.cabinId ?? null, m.model ?? '', m.serialNumber ?? '', m.status, m.notes],
        );
      },
      updateMachine: async (m) => {
        await client.query(
          'UPDATE eecp_machines SET code=$2, name=$3, room=$4, cabin_id=$5, model=$6, serial_number=$7, status=$8, notes=$9, updated_at=NOW() WHERE id=$1',
          [m.id, m.code, m.name, m.room, m.cabinId ?? null, m.model ?? '', m.serialNumber ?? '', m.status, m.notes],
        );
      },
      deleteMachine: async (id) => {
        await client.query('DELETE FROM eecp_machines WHERE id=$1', [id]);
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
          `SELECT p.*, COALESCE(d.name, st.name) AS assigned_doctor_name
           FROM patients p
           LEFT JOIN staff_profiles st ON st.id = p.assigned_doctor_id
           LEFT JOIN doctors d ON d.id = p.assigned_doctor_record_id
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
          assignedDoctorRecordId: r.assigned_doctor_record_id ?? null,
          assignedDoctorName: r.assigned_doctor_name ?? null,
          firstConsultationDate: r.first_consultation_date ?? null,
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
          `SELECT p.*, COALESCE(d.name, st.name) AS assigned_doctor_name
           FROM patients p
           LEFT JOIN staff_profiles st ON st.id = p.assigned_doctor_id
           LEFT JOIN doctors d ON d.id = p.assigned_doctor_record_id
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
          assignedDoctorRecordId: r.assigned_doctor_record_id ?? null,
          assignedDoctorName: r.assigned_doctor_name ?? null,
          firstConsultationDate: r.first_consultation_date ?? null,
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
        let docRecordId = p.assignedDoctorRecordId ?? null;
        if (!docRecordId && p.assignedDoctorId) {
          const { rows: dRows } = await client.query(
            'SELECT id FROM doctors WHERE legacy_staff_id=$1 OR staff_profile_id=$1 LIMIT 1',
            [p.assignedDoctorId],
          );
          docRecordId = dRows[0]?.id ?? null;
        }
        await client.query(
          `INSERT INTO patients (id, patient_code, full_name, phone, date_of_birth, age, gender, address, area_thana, emergency_contact, registration_date, registration_source, referral_source, assigned_doctor_id, assigned_doctor_record_id, first_consultation_date, medical_history, existing_conditions, current_medications, allergies, clinical_notes, status, source_lead_id, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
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
            docRecordId,
            p.firstConsultationDate ?? null,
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
          `UPDATE patients SET full_name=$2, phone=$3, date_of_birth=$4, age=$5, gender=$6, address=$7, area_thana=$8, emergency_contact=$9, assigned_doctor_id=$10, assigned_doctor_record_id=COALESCE($11, assigned_doctor_record_id), first_consultation_date=COALESCE($12, first_consultation_date), medical_history=$13, existing_conditions=$14, current_medications=$15, allergies=$16, clinical_notes=$17, status=$18, updated_at=NOW() WHERE id=$1`,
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
            p.assignedDoctorRecordId ?? null,
            p.firstConsultationDate ?? null,
            p.medicalHistory,
            p.existingConditions,
            p.currentMedications,
            p.allergies,
            p.clinicalNotes,
            p.status,
          ],
        );
      },

      listServiceEnrollments: async (patientId): Promise<ServiceEnrollment[]> => {
        const sql = patientId
          ? 'SELECT * FROM service_enrollments WHERE patient_id=$1 ORDER BY created_at DESC'
          : 'SELECT * FROM service_enrollments ORDER BY created_at DESC';
        const { rows } = patientId ? await client.query(sql, [patientId]) : await client.query(sql);
        return rows.map((r) => ({
          id: r.id,
          enrollmentCode: r.enrollment_code,
          patientId: r.patient_id,
          serviceType: r.service_type,
          legacyTreatmentId: r.legacy_treatment_id,
          assignedDoctorId: r.assigned_doctor_id,
          legacyDoctorStaffId: r.legacy_doctor_staff_id,
          packageFeePaisa: r.package_fee_paisa,
          discountPaisa: r.discount_paisa,
          netPackagePaisa: r.net_package_paisa,
          startDate: r.start_date,
          expectedCompletionDate: r.expected_completion_date,
          paymentDeadlineDate: r.payment_deadline_date,
          originalPaymentDeadlineDate: r.original_payment_deadline_date,
          paymentDeadlineExtendedAt: r.payment_deadline_extended_at
            ? toIso(r.payment_deadline_extended_at)
            : null,
          paymentDeadlineExtensionReason: r.payment_deadline_extension_reason,
          paymentDeadlineExtendedBy: r.payment_deadline_extended_by,
          targetSessions: r.target_sessions,
          completedSessionsCount: r.completed_sessions_count,
          protocolVersion: r.protocol_version === 1 ? 1 : 2,
          status: r.status,
          notes: r.notes,
          completedAt: r.completed_at ? toIso(r.completed_at) : null,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        }));
      },
      findServiceEnrollmentById: async (id): Promise<ServiceEnrollment | null> => {
        const { rows } = await client.query(
          'SELECT * FROM service_enrollments WHERE id=$1 FOR UPDATE',
          [id],
        );
        if (!rows[0]) return null;
        const r = rows[0];
        return {
          id: r.id,
          enrollmentCode: r.enrollment_code,
          patientId: r.patient_id,
          serviceType: r.service_type,
          legacyTreatmentId: r.legacy_treatment_id,
          assignedDoctorId: r.assigned_doctor_id,
          legacyDoctorStaffId: r.legacy_doctor_staff_id,
          packageFeePaisa: r.package_fee_paisa,
          discountPaisa: r.discount_paisa,
          netPackagePaisa: r.net_package_paisa,
          startDate: r.start_date,
          expectedCompletionDate: r.expected_completion_date,
          paymentDeadlineDate: r.payment_deadline_date,
          originalPaymentDeadlineDate: r.original_payment_deadline_date,
          paymentDeadlineExtendedAt: r.payment_deadline_extended_at
            ? toIso(r.payment_deadline_extended_at)
            : null,
          paymentDeadlineExtensionReason: r.payment_deadline_extension_reason,
          paymentDeadlineExtendedBy: r.payment_deadline_extended_by,
          targetSessions: r.target_sessions,
          completedSessionsCount: r.completed_sessions_count,
          protocolVersion: r.protocol_version === 1 ? 1 : 2,
          status: r.status,
          notes: r.notes,
          completedAt: r.completed_at ? toIso(r.completed_at) : null,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        };
      },
      insertServiceEnrollment: async (se) => {
        await client.query(
          `INSERT INTO service_enrollments (id, enrollment_code, patient_id, service_type, legacy_treatment_id, assigned_doctor_id, legacy_doctor_staff_id, package_fee_paisa, discount_paisa, net_package_paisa, start_date, expected_completion_date, payment_deadline_date, original_payment_deadline_date, payment_deadline_extended_at, payment_deadline_extension_reason, payment_deadline_extended_by, target_sessions, completed_sessions_count, protocol_version, status, notes, completed_at, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
          [
            se.id,
            se.enrollmentCode,
            se.patientId,
            se.serviceType,
            se.legacyTreatmentId,
            se.assignedDoctorId,
            se.legacyDoctorStaffId,
            se.packageFeePaisa,
            se.discountPaisa,
            se.netPackagePaisa,
            se.startDate,
            se.expectedCompletionDate,
            se.paymentDeadlineDate,
            se.originalPaymentDeadlineDate,
            se.paymentDeadlineExtendedAt,
            se.paymentDeadlineExtensionReason,
            se.paymentDeadlineExtendedBy,
            se.targetSessions,
            se.completedSessionsCount,
            se.protocolVersion,
            se.status,
            se.notes,
            se.completedAt,
            se.createdAt,
            se.updatedAt,
          ],
        );
      },
      updateServiceEnrollment: async (se) => {
        await client.query(
          `UPDATE service_enrollments SET assigned_doctor_id=$2, legacy_doctor_staff_id=$3, expected_completion_date=$4, target_sessions=$5, payment_deadline_date=$6, payment_deadline_extended_at=$7, payment_deadline_extension_reason=$8, payment_deadline_extended_by=$9, completed_sessions_count=$10, status=$11, notes=$12, completed_at=$13, updated_at=NOW() WHERE id=$1`,
          [
            se.id,
            se.assignedDoctorId,
            se.legacyDoctorStaffId,
            se.expectedCompletionDate,
            se.targetSessions,
            se.paymentDeadlineDate,
            se.paymentDeadlineExtendedAt,
            se.paymentDeadlineExtensionReason,
            se.paymentDeadlineExtendedBy,
            se.completedSessionsCount,
            se.status,
            se.notes,
            se.completedAt,
          ],
        );
      },

      listTreatments: async () => {
        const { rows } = await client.query(
          `SELECT t.*, COALESCE(d.name, st.name) AS assigned_doctor_name
           FROM eecp_treatments t
           LEFT JOIN staff_profiles st ON st.id = t.assigned_doctor_id
           LEFT JOIN doctors d ON d.id = t.doctor_id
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
          doctorId: r.doctor_id ?? null,
          assignedDoctorName: r.assigned_doctor_name ?? null,
          protocolVersion: r.protocol_version === 2 ? (2 as const) : (1 as const),
          paymentDeadlineDate: r.payment_deadline_date ?? undefined,
          originalPaymentDeadlineDate: r.original_payment_deadline_date ?? undefined,
          serviceEnrollmentId: r.service_enrollment_id ?? null,
          status: r.status,
          completedSessionsCount: r.completed_sessions_count,
          totalSessionsTarget: r.total_sessions_target === 36 ? 36 : 35,
          completedAt: r.completed_at ? toIso(r.completed_at) : null,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        }));
      },
      findTreatmentById: async (id) => {
        const { rows } = await client.query(
          `SELECT t.*, COALESCE(d.name, st.name) AS assigned_doctor_name
           FROM eecp_treatments t
           LEFT JOIN staff_profiles st ON st.id = t.assigned_doctor_id
           LEFT JOIN doctors d ON d.id = t.doctor_id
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
          doctorId: r.doctor_id ?? null,
          assignedDoctorName: r.assigned_doctor_name ?? null,
          protocolVersion: r.protocol_version === 2 ? (2 as const) : (1 as const),
          paymentDeadlineDate: r.payment_deadline_date ?? undefined,
          originalPaymentDeadlineDate: r.original_payment_deadline_date ?? undefined,
          serviceEnrollmentId: r.service_enrollment_id ?? null,
          status: r.status,
          completedSessionsCount: r.completed_sessions_count,
          totalSessionsTarget: r.total_sessions_target === 36 ? 36 : 35,
          completedAt: r.completed_at ? toIso(r.completed_at) : null,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        };
      },
      insertTreatment: async (t) => {
        const deadline = t.paymentDeadlineDate ?? calculatePaymentDeadlineDate(t.startDate);
        const origDeadline = t.originalPaymentDeadlineDate ?? deadline;
        const proto = t.protocolVersion ?? (t.totalSessionsTarget >= 36 ? 2 : 1);
        let docId = t.doctorId ?? null;
        if (!docId && t.assignedDoctorId) {
          const { rows: dRows } = await client.query(
            'SELECT id FROM doctors WHERE legacy_staff_id=$1 OR staff_profile_id=$1 LIMIT 1',
            [t.assignedDoctorId],
          );
          docId = dRows[0]?.id ?? null;
        }
        await client.query(
          `INSERT INTO eecp_treatments (id, treatment_code, patient_id, package_fee_paisa, discount_paisa, net_package_paisa, start_date, expected_completion_date, assigned_doctor_id, doctor_id, protocol_version, payment_deadline_date, original_payment_deadline_date, status, completed_sessions_count, total_sessions_target, completed_at, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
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
            docId,
            proto,
            deadline,
            origDeadline,
            t.status,
            t.completedSessionsCount,
            t.totalSessionsTarget,
            t.completedAt,
            t.createdAt,
            t.updatedAt,
          ],
        );
        const seId = t.serviceEnrollmentId ?? t.id;
        await client.query(
          `INSERT INTO service_enrollments (id, enrollment_code, patient_id, service_type, legacy_treatment_id, assigned_doctor_id, legacy_doctor_staff_id, package_fee_paisa, discount_paisa, net_package_paisa, start_date, expected_completion_date, payment_deadline_date, original_payment_deadline_date, target_sessions, completed_sessions_count, protocol_version, status, notes, completed_at, created_at, updated_at)
           VALUES ($1,$2,$3,'EECP',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
           ON CONFLICT (id) DO NOTHING`,
          [
            seId,
            t.treatmentCode,
            t.patientId,
            t.id,
            docId,
            t.assignedDoctorId,
            t.packageFeePaisa,
            t.discountPaisa,
            t.netPackagePaisa,
            t.startDate,
            t.expectedCompletionDate,
            deadline,
            origDeadline,
            t.totalSessionsTarget,
            t.completedSessionsCount,
            proto,
            t.status,
            'Synced EECP treatment enrollment',
            t.completedAt,
            t.createdAt,
            t.updatedAt,
          ],
        );
        await client.query('UPDATE eecp_treatments SET service_enrollment_id=$2 WHERE id=$1', [
          t.id,
          seId,
        ]);
      },
      updateTreatment: async (t) => {
        await client.query(
          `UPDATE eecp_treatments SET status=$2, completed_sessions_count=$3, completed_at=$4, assigned_doctor_id=$5, updated_at=NOW() WHERE id=$1`,
          [t.id, t.status, t.completedSessionsCount, t.completedAt, t.assignedDoctorId],
        );
        await client.query(
          `UPDATE service_enrollments SET status=$2, completed_sessions_count=$3, completed_at=$4, legacy_doctor_staff_id=$5, updated_at=NOW() WHERE id=$1 OR legacy_treatment_id=$1`,
          [t.id, t.status, t.completedSessionsCount, t.completedAt, t.assignedDoctorId],
        );
      },

      listSessions: async (treatmentId) => {
        const sql = `SELECT s.*, m.name AS machine_name, op.name AS operator_name, COALESCE(dr.name, doc.name) AS doctor_name
           FROM eecp_sessions s
           LEFT JOIN eecp_machines m ON m.id = s.machine_id
           LEFT JOIN staff_profiles op ON op.id = s.operator_id
           LEFT JOIN staff_profiles doc ON doc.id = s.doctor_id
           LEFT JOIN doctors dr ON dr.id = s.doctor_record_id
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
          protocolVersion: r.protocol_version === 2 ? (2 as const) : (1 as const),
          expectedDurationMinutes: r.expected_duration_minutes ?? null,
          preBp: r.pre_bp,
          postBp: r.post_bp,
          prePulse: r.pre_pulse,
          postPulse: r.post_pulse,
          dsRatio: r.ds_ratio,
          operatorId: r.operator_id,
          operatorName: r.operator_name ?? null,
          doctorId: r.doctor_id,
          doctorRecordId: r.doctor_record_id ?? null,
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
          `SELECT s.*, m.name AS machine_name, op.name AS operator_name, COALESCE(dr.name, doc.name) AS doctor_name
           FROM eecp_sessions s
           LEFT JOIN eecp_machines m ON m.id = s.machine_id
           LEFT JOIN staff_profiles op ON op.id = s.operator_id
           LEFT JOIN staff_profiles doc ON doc.id = s.doctor_id
           LEFT JOIN doctors dr ON dr.id = s.doctor_record_id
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
          protocolVersion: r.protocol_version === 2 ? (2 as const) : (1 as const),
          expectedDurationMinutes: r.expected_duration_minutes ?? null,
          preBp: r.pre_bp,
          postBp: r.post_bp,
          prePulse: r.pre_pulse,
          postPulse: r.post_pulse,
          dsRatio: r.ds_ratio,
          operatorId: r.operator_id,
          operatorName: r.operator_name ?? null,
          doctorId: r.doctor_id,
          doctorRecordId: r.doctor_record_id ?? null,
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
          `INSERT INTO eecp_sessions (id, session_code, treatment_id, patient_id, session_number, session_date, start_time, end_time, machine_id, protocol_version, expected_duration_minutes, pre_bp, post_bp, pre_pulse, post_pulse, ds_ratio, operator_id, doctor_id, doctor_record_id, notes, status, appointment_id, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)`,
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
            ses.protocolVersion ?? 1,
            ses.expectedDurationMinutes ?? 60,
            ses.preBp,
            ses.postBp,
            ses.prePulse,
            ses.postPulse,
            ses.dsRatio,
            ses.operatorId,
            ses.doctorId,
            ses.doctorRecordId ?? null,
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
          `UPDATE eecp_sessions SET session_number=$2, session_date=$3, start_time=$4, end_time=$5, machine_id=$6, pre_bp=$7, post_bp=$8, pre_pulse=$9, post_pulse=$10, ds_ratio=$11, operator_id=$12, doctor_id=$13, notes=$14, status=$15, protocol_version=$16, expected_duration_minutes=$17, doctor_record_id=$18, updated_at=NOW() WHERE id=$1`,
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
            ses.protocolVersion ?? 2,
            ses.expectedDurationMinutes ?? null,
            ses.doctorRecordId ?? null,
          ],
        );
      },

      listDetoxSessions: async (enrollmentId): Promise<DetoxSession[]> => {
        const sql = `SELECT ds.*, cb.cabin_number, dr.name AS doctor_name, st.name AS staff_name
           FROM detox_sessions ds
           LEFT JOIN cabins cb ON cb.id = ds.cabin_id
           LEFT JOIN doctors dr ON dr.id = ds.doctor_id
           LEFT JOIN staff_profiles st ON st.id = ds.staff_id
           ${enrollmentId ? 'WHERE ds.enrollment_id = $1' : ''}
           ORDER BY ds.session_number ASC, ds.created_at ASC`;
        const { rows } = enrollmentId ? await client.query(sql, [enrollmentId]) : await client.query(sql);
        return rows.map((r) => ({
          id: r.id,
          sessionCode: r.session_code,
          enrollmentId: r.enrollment_id,
          patientId: r.patient_id,
          sessionNumber: r.session_number,
          sessionDate: r.session_date,
          startTime: r.start_time,
          endTime: r.end_time,
          cabinId: r.cabin_id,
          cabinNumber: r.cabin_number ?? null,
          doctorId: r.doctor_id,
          doctorName: r.doctor_name ?? null,
          staffId: r.staff_id,
          staffName: r.staff_name ?? null,
          detoxRegimen: r.detox_regimen,
          vitalsNotes: r.vitals_notes,
          notes: r.notes,
          status: r.status,
          appointmentId: r.appointment_id,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        }));
      },
      findDetoxSessionById: async (id): Promise<DetoxSession | null> => {
        const { rows } = await client.query(
          `SELECT ds.*, cb.cabin_number, dr.name AS doctor_name, st.name AS staff_name
           FROM detox_sessions ds
           LEFT JOIN cabins cb ON cb.id = ds.cabin_id
           LEFT JOIN doctors dr ON dr.id = ds.doctor_id
           LEFT JOIN staff_profiles st ON st.id = ds.staff_id
           WHERE ds.id=$1 FOR UPDATE OF ds`,
          [id],
        );
        if (!rows[0]) return null;
        const r = rows[0];
        return {
          id: r.id,
          sessionCode: r.session_code,
          enrollmentId: r.enrollment_id,
          patientId: r.patient_id,
          sessionNumber: r.session_number,
          sessionDate: r.session_date,
          startTime: r.start_time,
          endTime: r.end_time,
          cabinId: r.cabin_id,
          cabinNumber: r.cabin_number ?? null,
          doctorId: r.doctor_id,
          doctorName: r.doctor_name ?? null,
          staffId: r.staff_id,
          staffName: r.staff_name ?? null,
          detoxRegimen: r.detox_regimen,
          vitalsNotes: r.vitals_notes,
          notes: r.notes,
          status: r.status,
          appointmentId: r.appointment_id,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        };
      },
      insertDetoxSession: async (ds) => {
        await client.query(
          `INSERT INTO detox_sessions (id, session_code, enrollment_id, patient_id, session_number, session_date, start_time, end_time, cabin_id, doctor_id, staff_id, detox_regimen, vitals_notes, notes, status, appointment_id, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
          [
            ds.id,
            ds.sessionCode,
            ds.enrollmentId,
            ds.patientId,
            ds.sessionNumber,
            ds.sessionDate,
            ds.startTime,
            ds.endTime,
            ds.cabinId,
            ds.doctorId,
            ds.staffId,
            ds.detoxRegimen,
            ds.vitalsNotes,
            ds.notes,
            ds.status,
            ds.appointmentId,
            ds.createdAt,
            ds.updatedAt,
          ],
        );
      },
      updateDetoxSession: async (ds) => {
        await client.query(
          `UPDATE detox_sessions SET session_number=$2, session_date=$3, start_time=$4, end_time=$5, cabin_id=$6, doctor_id=$7, staff_id=$8, detox_regimen=$9, vitals_notes=$10, notes=$11, status=$12, updated_at=NOW() WHERE id=$1`,
          [
            ds.id,
            ds.sessionNumber,
            ds.sessionDate,
            ds.startTime,
            ds.endTime,
            ds.cabinId,
            ds.doctorId,
            ds.staffId,
            ds.detoxRegimen,
            ds.vitalsNotes,
            ds.notes,
            ds.status,
          ],
        );
      },

      listDietCards: async (patientId): Promise<DietCard[]> => {
        const sql = `SELECT dc.*, dr.name AS assigned_doctor_name
           FROM diet_cards dc
           LEFT JOIN doctors dr ON dr.id = dc.assigned_doctor_id
           ${patientId ? 'WHERE dc.patient_id = $1' : ''}
           ORDER BY dc.created_at DESC`;
        const { rows } = patientId ? await client.query(sql, [patientId]) : await client.query(sql);
        return rows.map((r) => ({
          id: r.id,
          cardCode: r.card_code,
          enrollmentId: r.enrollment_id,
          patientId: r.patient_id,
          assignedDoctorId: r.assigned_doctor_id,
          assignedDoctorName: r.assigned_doctor_name ?? null,
          title: r.title,
          startDate: r.start_date,
          reviewDate: r.review_date,
          endDate: r.end_date,
          mealPlan: r.meal_plan ?? {},
          dietaryRestrictions: r.dietary_restrictions,
          clinicalGoals: r.clinical_goals,
          status: r.status,
          notes: r.notes,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        }));
      },
      findDietCardById: async (id): Promise<DietCard | null> => {
        const { rows } = await client.query(
          `SELECT dc.*, dr.name AS assigned_doctor_name
           FROM diet_cards dc
           LEFT JOIN doctors dr ON dr.id = dc.assigned_doctor_id
           WHERE dc.id=$1 FOR UPDATE OF dc`,
          [id],
        );
        if (!rows[0]) return null;
        const r = rows[0];
        return {
          id: r.id,
          cardCode: r.card_code,
          enrollmentId: r.enrollment_id,
          patientId: r.patient_id,
          assignedDoctorId: r.assigned_doctor_id,
          assignedDoctorName: r.assigned_doctor_name ?? null,
          title: r.title,
          startDate: r.start_date,
          reviewDate: r.review_date,
          endDate: r.end_date,
          mealPlan: r.meal_plan ?? {},
          dietaryRestrictions: r.dietary_restrictions,
          clinicalGoals: r.clinical_goals,
          status: r.status,
          notes: r.notes,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        };
      },
      insertDietCard: async (card) => {
        await client.query(
          `INSERT INTO diet_cards (id, card_code, enrollment_id, patient_id, assigned_doctor_id, title, start_date, review_date, end_date, meal_plan, dietary_restrictions, clinical_goals, status, notes, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15,$16)`,
          [
            card.id,
            card.cardCode,
            card.enrollmentId,
            card.patientId,
            card.assignedDoctorId,
            card.title,
            card.startDate,
            card.reviewDate,
            card.endDate,
            JSON.stringify(card.mealPlan ?? {}),
            card.dietaryRestrictions,
            card.clinicalGoals,
            card.status,
            card.notes,
            card.createdAt,
            card.updatedAt,
          ],
        );
      },
      updateDietCard: async (card) => {
        await client.query(
          `UPDATE diet_cards SET assigned_doctor_id=$2, title=$3, review_date=$4, end_date=$5, meal_plan=$6::jsonb, dietary_restrictions=$7, clinical_goals=$8, status=$9, notes=$10, start_date=$11, updated_at=NOW() WHERE id=$1`,
          [
            card.id,
            card.assignedDoctorId,
            card.title,
            card.reviewDate,
            card.endDate,
            JSON.stringify(card.mealPlan ?? {}),
            card.dietaryRestrictions,
            card.clinicalGoals,
            card.status,
            card.notes,
            card.startDate,
          ],
        );
      },

      listDietDailyLogs: async (dietCardId): Promise<DietDailyLog[]> => {
        const sql = dietCardId
          ? 'SELECT * FROM diet_daily_logs WHERE diet_card_id=$1 ORDER BY log_date DESC'
          : 'SELECT * FROM diet_daily_logs ORDER BY log_date DESC';
        const { rows } = dietCardId ? await client.query(sql, [dietCardId]) : await client.query(sql);
        return rows.map((r) => ({
          id: r.id,
          dietCardId: r.diet_card_id,
          enrollmentId: r.enrollment_id,
          patientId: r.patient_id,
          logDate: r.log_date,
          adherenceStatus: r.adherence_status,
          mealsSummary: r.meals_summary ?? {},
          weightKgTenths: r.weight_kg_tenths,
          bpReading: r.bp_reading,
          symptomsNotes: r.symptoms_notes,
          notes: r.notes,
          recordedById: r.recorded_by_id,
          recordedByName: r.recorded_by_name,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        }));
      },
      findDietDailyLogById: async (id): Promise<DietDailyLog | null> => {
        const { rows } = await client.query(
          'SELECT * FROM diet_daily_logs WHERE id=$1 FOR UPDATE',
          [id],
        );
        if (!rows[0]) return null;
        const r = rows[0];
        return {
          id: r.id,
          dietCardId: r.diet_card_id,
          enrollmentId: r.enrollment_id,
          patientId: r.patient_id,
          logDate: r.log_date,
          adherenceStatus: r.adherence_status,
          mealsSummary: r.meals_summary ?? {},
          weightKgTenths: r.weight_kg_tenths,
          bpReading: r.bp_reading,
          symptomsNotes: r.symptoms_notes,
          notes: r.notes,
          recordedById: r.recorded_by_id,
          recordedByName: r.recorded_by_name,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        };
      },
      insertDietDailyLog: async (log) => {
        await client.query(
          `INSERT INTO diet_daily_logs (id, diet_card_id, enrollment_id, patient_id, log_date, adherence_status, meals_summary, weight_kg_tenths, bp_reading, symptoms_notes, notes, recorded_by_id, recorded_by_name, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            log.id,
            log.dietCardId,
            log.enrollmentId,
            log.patientId,
            log.logDate,
            log.adherenceStatus,
            JSON.stringify(log.mealsSummary ?? {}),
            log.weightKgTenths,
            log.bpReading,
            log.symptomsNotes,
            log.notes,
            log.recordedById,
            log.recordedByName,
            log.createdAt,
            log.updatedAt,
          ],
        );
      },
      updateDietDailyLog: async (log) => {
        await client.query(
          `UPDATE diet_daily_logs SET adherence_status=$2, meals_summary=$3::jsonb, weight_kg_tenths=$4, bp_reading=$5, symptoms_notes=$6, notes=$7, log_date=$8, updated_at=NOW() WHERE id=$1`,
          [
            log.id,
            log.adherenceStatus,
            JSON.stringify(log.mealsSummary ?? {}),
            log.weightKgTenths,
            log.bpReading,
            log.symptomsNotes,
            log.notes,
            log.logDate,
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
          `SELECT a.*, p.full_name AS patient_name, p.patient_code, m.name AS machine_name, cb.cabin_number, st.name AS staff_name, COALESCE(dr.name, doc.name) AS doctor_name
           FROM appointments a
           JOIN patients p ON p.id = a.patient_id
           LEFT JOIN eecp_machines m ON m.id = a.machine_id
           LEFT JOIN cabins cb ON cb.id = a.cabin_id
           LEFT JOIN staff_profiles st ON st.id = a.staff_id
           LEFT JOIN staff_profiles doc ON doc.id = a.doctor_id
           LEFT JOIN doctors dr ON dr.id = a.doctor_record_id
           ORDER BY a.appointment_date ASC, a.start_time ASC`,
        );
        return rows.map((r) => ({
          id: r.id,
          appointmentCode: r.appointment_code,
          patientId: r.patient_id,
          patientName: r.patient_name,
          patientCode: r.patient_code,
          treatmentId: r.treatment_id,
          serviceEnrollmentId: r.service_enrollment_id ?? null,
          machineId: r.machine_id ?? '',
          machineName: r.machine_name ?? '',
          cabinId: r.cabin_id ?? null,
          cabinNumber: r.cabin_number ?? null,
          staffId: r.staff_id,
          staffName: r.staff_name ?? null,
          doctorId: r.doctor_id,
          doctorRecordId: r.doctor_record_id ?? null,
          doctorName: r.doctor_name ?? null,
          appointmentDate: r.appointment_date,
          startTime: r.start_time,
          endTime: r.end_time,
          durationMinutes: r.duration_minutes,
          appointmentType: r.appointment_type,
          serviceType: r.service_type ?? null,
          sessionNumber: r.session_number ?? null,
          feePolicyApplied: r.fee_policy_applied ?? null,
          consultationFeePaisa: r.consultation_fee_paisa ?? 0,
          feeWaived: Boolean(r.fee_waived),
          feeWaiverReason: r.fee_waiver_reason ?? '',
          status: r.status,
          notes: r.notes,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        }));
      },
      findAppointmentById: async (id) => {
        const { rows } = await client.query(
          `SELECT a.*, p.full_name AS patient_name, p.patient_code, m.name AS machine_name, cb.cabin_number, st.name AS staff_name, COALESCE(dr.name, doc.name) AS doctor_name
           FROM appointments a
           JOIN patients p ON p.id = a.patient_id
           LEFT JOIN eecp_machines m ON m.id = a.machine_id
           LEFT JOIN cabins cb ON cb.id = a.cabin_id
           LEFT JOIN staff_profiles st ON st.id = a.staff_id
           LEFT JOIN staff_profiles doc ON doc.id = a.doctor_id
           LEFT JOIN doctors dr ON dr.id = a.doctor_record_id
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
          serviceEnrollmentId: r.service_enrollment_id ?? null,
          machineId: r.machine_id ?? '',
          machineName: r.machine_name ?? '',
          cabinId: r.cabin_id ?? null,
          cabinNumber: r.cabin_number ?? null,
          staffId: r.staff_id,
          staffName: r.staff_name ?? null,
          doctorId: r.doctor_id,
          doctorRecordId: r.doctor_record_id ?? null,
          doctorName: r.doctor_name ?? null,
          appointmentDate: r.appointment_date,
          startTime: r.start_time,
          endTime: r.end_time,
          durationMinutes: r.duration_minutes,
          appointmentType: r.appointment_type,
          serviceType: r.service_type ?? null,
          sessionNumber: r.session_number ?? null,
          feePolicyApplied: r.fee_policy_applied ?? null,
          consultationFeePaisa: r.consultation_fee_paisa ?? 0,
          feeWaived: Boolean(r.fee_waived),
          feeWaiverReason: r.fee_waiver_reason ?? '',
          status: r.status,
          notes: r.notes,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        };
      },
      insertAppointment: async (a) => {
        await client.query(
          `INSERT INTO appointments (id, appointment_code, patient_id, treatment_id, service_enrollment_id, machine_id, cabin_id, staff_id, doctor_id, doctor_record_id, appointment_date, start_time, end_time, duration_minutes, appointment_type, service_type, session_number, fee_policy_applied, consultation_fee_paisa, fee_waived, fee_waiver_reason, status, notes, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
          [
            a.id,
            a.appointmentCode,
            a.patientId,
            emptyToNull(a.treatmentId),
            emptyToNull(a.serviceEnrollmentId),
            emptyToNull(a.machineId),
            emptyToNull(a.cabinId),
            a.staffId,
            a.doctorId,
            emptyToNull(a.doctorRecordId),
            a.appointmentDate,
            a.startTime,
            a.endTime,
            a.durationMinutes,
            a.appointmentType,
            a.serviceType ?? null,
            a.sessionNumber ?? null,
            a.feePolicyApplied ?? null,
            a.consultationFeePaisa ?? 0,
            a.feeWaived ?? false,
            a.feeWaiverReason ?? '',
            a.status,
            a.notes,
            a.createdAt,
            a.updatedAt,
          ],
        );
      },
      updateAppointment: async (a) => {
        await client.query(
          `UPDATE appointments SET machine_id=$2, cabin_id=$3, staff_id=$4, doctor_id=$5, doctor_record_id=$6, appointment_date=$7, start_time=$8, end_time=$9, duration_minutes=$10, appointment_type=$11, service_type=$12, service_enrollment_id=$13, session_number=$14, fee_policy_applied=$15, consultation_fee_paisa=$16, fee_waived=$17, fee_waiver_reason=$18, status=$19, notes=$20, updated_at=NOW() WHERE id=$1`,
          [
            a.id,
            emptyToNull(a.machineId),
            emptyToNull(a.cabinId),
            a.staffId,
            a.doctorId,
            emptyToNull(a.doctorRecordId),
            a.appointmentDate,
            a.startTime,
            a.endTime,
            a.durationMinutes,
            a.appointmentType,
            a.serviceType ?? null,
            emptyToNull(a.serviceEnrollmentId),
            a.sessionNumber ?? null,
            a.feePolicyApplied ?? null,
            a.consultationFeePaisa ?? 0,
            a.feeWaived ?? false,
            a.feeWaiverReason ?? '',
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
          treatmentId: r.treatment_id ?? '',
          serviceEnrollmentId: r.service_enrollment_id ?? null,
          serviceType: r.service_type ?? 'EECP',
          appointmentId: r.appointment_id ?? null,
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
          receivedByCode: r.received_by_code ?? null,
          referringDoctorName: r.referring_doctor_name ?? '',
          printCount: Number(r.print_count ?? 0),
          lastPrintedAt: r.last_printed_at ? toIso(r.last_printed_at) : null,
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
          treatmentId: r.treatment_id ?? '',
          serviceEnrollmentId: r.service_enrollment_id ?? null,
          serviceType: r.service_type ?? 'EECP',
          appointmentId: r.appointment_id ?? null,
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
          receivedByCode: r.received_by_code ?? null,
          referringDoctorName: r.referring_doctor_name ?? '',
          printCount: Number(r.print_count ?? 0),
          lastPrintedAt: r.last_printed_at ? toIso(r.last_printed_at) : null,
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
          `INSERT INTO payments (id, payment_code, receipt_number, patient_id, treatment_id, service_enrollment_id, service_type, appointment_id, payment_datetime, amount_paisa, payment_method, provider_type, provider_id, provider_snapshot, external_trx_id, masked_sender_account, previous_balance_paisa, remaining_balance_snapshot_paisa, received_by_id, received_by_name, received_by_code, referring_doctor_name, print_count, last_printed_at, verification_status, verified_by_id, verified_by_name, verified_at, rejection_reason, remarks, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31)`,
          [
            pay.id,
            pay.paymentCode,
            pay.receiptNumber,
            pay.patientId,
            emptyToNull(pay.treatmentId),
            emptyToNull(pay.serviceEnrollmentId) ?? emptyToNull(pay.treatmentId),
            pay.serviceType ?? 'EECP',
            emptyToNull(pay.appointmentId),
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
            pay.receivedByCode ?? null,
            pay.referringDoctorName ?? '',
            pay.printCount ?? 0,
            pay.lastPrintedAt ?? null,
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
      recordPaymentPrint: async (id, printedAtIso) => {
        const before = await client.query(
          'SELECT print_count FROM payments WHERE id=$1 FOR UPDATE',
          [id],
        );
        if (!before.rows[0]) return null;
        const previousPrintCount = Number(before.rows[0].print_count ?? 0);
        await client.query(
          'UPDATE payments SET print_count = print_count + 1, last_printed_at = $2 WHERE id = $1',
          [id, printedAtIso],
        );
        const { rows } = await client.query(
          `SELECT pay.*, p.patient_code, p.full_name AS patient_name
           FROM payments pay
           JOIN patients p ON p.id = pay.patient_id
           WHERE pay.id=$1`,
          [id],
        );
        const r = rows[0];
        return {
          previousPrintCount,
          payment: {
            id: r.id,
            paymentCode: r.payment_code,
            receiptNumber: r.receipt_number,
            patientId: r.patient_id,
            patientCode: r.patient_code,
            patientName: r.patient_name,
            treatmentId: r.treatment_id ?? '',
            serviceEnrollmentId: r.service_enrollment_id ?? null,
            serviceType: r.service_type ?? 'EECP',
            appointmentId: r.appointment_id ?? null,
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
            receivedByCode: r.received_by_code ?? null,
            referringDoctorName: r.referring_doctor_name ?? '',
            printCount: Number(r.print_count ?? 0),
            lastPrintedAt: r.last_printed_at ? toIso(r.last_printed_at) : null,
            verificationStatus: r.verification_status,
            verifiedById: r.verified_by_id,
            verifiedByName: r.verified_by_name,
            verifiedAt: r.verified_at ? toIso(r.verified_at) : null,
            rejectionReason: r.rejection_reason,
            remarks: r.remarks,
            createdAt: toIso(r.created_at),
          },
        };
      },

      listInstallments: async (treatmentId) => {
        const { rows } = treatmentId
          ? await client.query(
              'SELECT * FROM installment_plans WHERE treatment_id=$1 OR service_enrollment_id=$1 ORDER BY installment_number ASC',
              [treatmentId],
            )
          : await client.query('SELECT * FROM installment_plans ORDER BY due_date ASC');
        return rows.map((r) => ({
          id: r.id,
          treatmentId: r.treatment_id ?? '',
          serviceEnrollmentId: r.service_enrollment_id ?? null,
          patientId: r.patient_id,
          installmentNumber: r.installment_number,
          dueDate: r.due_date,
          amountPaisa: r.amount_paisa,
          isLegacy: r.is_legacy ?? true,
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
          treatmentId: r.treatment_id ?? '',
          serviceEnrollmentId: r.service_enrollment_id ?? null,
          patientId: r.patient_id,
          installmentNumber: r.installment_number,
          dueDate: r.due_date,
          amountPaisa: r.amount_paisa,
          isLegacy: r.is_legacy ?? true,
          status: r.status,
          notes: r.notes,
        };
      },
      insertInstallment: async (ins) => {
        await client.query(
          `INSERT INTO installment_plans (id, treatment_id, service_enrollment_id, patient_id, installment_number, due_date, amount_paisa, is_legacy, status, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            ins.id,
            emptyToNull(ins.treatmentId),
            emptyToNull(ins.serviceEnrollmentId) ?? emptyToNull(ins.treatmentId),
            ins.patientId,
            ins.installmentNumber,
            ins.dueDate,
            ins.amountPaisa,
            ins.isLegacy ?? false,
            ins.status,
            ins.notes,
          ],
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
          treatmentId: r.treatment_id ?? '',
          serviceEnrollmentId: r.service_enrollment_id ?? null,
          serviceType: r.service_type ?? 'EECP',
          appointmentId: r.appointment_id ?? null,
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
          treatmentId: r.treatment_id ?? '',
          serviceEnrollmentId: r.service_enrollment_id ?? null,
          serviceType: r.service_type ?? 'EECP',
          appointmentId: r.appointment_id ?? null,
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
          `INSERT INTO refunds (id, refund_code, patient_id, treatment_id, service_enrollment_id, service_type, appointment_id, payment_id, refund_date, amount_paisa, refund_method, reason, verification_status, verified_by_id, verified_by_name, verified_at, created_by_id, created_by_name, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
          [
            ref.id,
            ref.refundCode,
            ref.patientId,
            emptyToNull(ref.treatmentId),
            emptyToNull(ref.serviceEnrollmentId) ?? emptyToNull(ref.treatmentId),
            ref.serviceType ?? 'EECP',
            emptyToNull(ref.appointmentId),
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
          categoryId: r.category_id ?? null,
          description: r.description,
          amountPaisa: r.amount_paisa,
          paymentMethod: r.payment_method,
          cashSource: r.cash_source === 'Petty Cash' ? 'Petty Cash' : 'Counter Cash',
          paidTo: r.paid_to,
          payeePhone: r.payee_phone ?? '',
          reference: r.reference,
          recordedById: r.recorded_by_id,
          recordedByName: r.recorded_by_name,
          recordedByCode: r.recorded_by_code ?? null,
          printCount: Number(r.print_count ?? 0),
          lastPrintedAt: r.last_printed_at ? toIso(r.last_printed_at) : null,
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
          categoryId: r.category_id ?? null,
          description: r.description,
          amountPaisa: r.amount_paisa,
          paymentMethod: r.payment_method,
          cashSource: r.cash_source === 'Petty Cash' ? 'Petty Cash' : 'Counter Cash',
          paidTo: r.paid_to,
          payeePhone: r.payee_phone ?? '',
          reference: r.reference,
          recordedById: r.recorded_by_id,
          recordedByName: r.recorded_by_name,
          recordedByCode: r.recorded_by_code ?? null,
          printCount: Number(r.print_count ?? 0),
          lastPrintedAt: r.last_printed_at ? toIso(r.last_printed_at) : null,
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
        let catId = exp.categoryId ?? null;
        if (!catId) {
          const { rows } = await client.query(
            'SELECT id FROM expense_categories WHERE LOWER(name) = LOWER($1) LIMIT 1',
            [String(exp.category).trim()],
          );
          catId = rows[0]?.id ?? null;
        }
        if (!catId) {
          throw new Error(`Expense category "${exp.category}" does not exist.`);
        }
        await client.query(
          `INSERT INTO expenses (id, expense_code, voucher_number, expense_date, category, category_id, description, amount_paisa, payment_method, cash_source, paid_to, payee_phone, reference, recorded_by_id, recorded_by_name, recorded_by_code, print_count, last_printed_at, approved_by_id, approved_by_name, approved_at, status, rejection_reason, notes, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
          [
            exp.id,
            exp.expenseCode,
            exp.voucherNumber,
            exp.expenseDate,
            exp.category,
            catId,
            exp.description,
            exp.amountPaisa,
            exp.paymentMethod,
            exp.cashSource ?? 'Counter Cash',
            exp.paidTo,
            exp.payeePhone ?? '',
            exp.reference,
            exp.recordedById,
            exp.recordedByName,
            exp.recordedByCode ?? null,
            exp.printCount ?? 0,
            exp.lastPrintedAt ?? null,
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
        let catId = exp.categoryId ?? null;
        if (!catId) {
          const { rows } = await client.query(
            'SELECT id FROM expense_categories WHERE LOWER(name) = LOWER($1) LIMIT 1',
            [String(exp.category).trim()],
          );
          catId = rows[0]?.id ?? null;
        }
        if (!catId) {
          throw new Error(`Expense category "${exp.category}" does not exist.`);
        }
        await client.query(
          `UPDATE expenses SET expense_date=$2, category=$3, category_id=$4, description=$5, amount_paisa=$6, payment_method=$7, cash_source=$8, paid_to=$9, payee_phone=$10, reference=$11, approved_by_id=$12, approved_by_name=$13, approved_at=$14, status=$15, rejection_reason=$16, notes=$17 WHERE id=$1`,
          [
            exp.id,
            exp.expenseDate,
            exp.category,
            catId,
            exp.description,
            exp.amountPaisa,
            exp.paymentMethod,
            exp.cashSource ?? 'Counter Cash',
            exp.paidTo,
            exp.payeePhone ?? '',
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
      recordExpensePrint: async (id, printedAtIso) => {
        const before = await client.query(
          'SELECT print_count FROM expenses WHERE id=$1 FOR UPDATE',
          [id],
        );
        if (!before.rows[0]) return null;
        const previousPrintCount = Number(before.rows[0].print_count ?? 0);
        const { rows } = await client.query(
          `UPDATE expenses SET print_count = print_count + 1, last_printed_at = $2 WHERE id = $1 RETURNING *`,
          [id, printedAtIso],
        );
        const r = rows[0];
        return {
          previousPrintCount,
          expense: {
            id: r.id,
            expenseCode: r.expense_code,
            voucherNumber: r.voucher_number,
            expenseDate: r.expense_date,
            category: r.category,
            categoryId: r.category_id ?? null,
            description: r.description,
            amountPaisa: r.amount_paisa,
            paymentMethod: r.payment_method,
            cashSource: r.cash_source === 'Petty Cash' ? 'Petty Cash' : 'Counter Cash',
            paidTo: r.paid_to,
            payeePhone: r.payee_phone ?? '',
            reference: r.reference,
            recordedById: r.recorded_by_id,
            recordedByName: r.recorded_by_name,
            recordedByCode: r.recorded_by_code ?? null,
            printCount: Number(r.print_count ?? 0),
            lastPrintedAt: r.last_printed_at ? toIso(r.last_printed_at) : null,
            approvedById: r.approved_by_id,
            approvedByName: r.approved_by_name,
            approvedAt: r.approved_at ? toIso(r.approved_at) : null,
            status: r.status,
            rejectionReason: r.rejection_reason,
            notes: r.notes,
            createdAt: toIso(r.created_at),
          },
        };
      },

      nextDailyDocumentSerial: async (docType: DocumentSequenceType, businessDateYyMmDd: string) => {
        const { rows } = await client.query<{ last_serial: number }>(
          `INSERT INTO document_sequences (doc_type, business_date, last_serial, updated_at)
           VALUES ($1, $2, 1, NOW())
           ON CONFLICT (doc_type, business_date)
           DO UPDATE SET last_serial = document_sequences.last_serial + 1, updated_at = NOW()
           RETURNING last_serial`,
          [docType, businessDateYyMmDd],
        );
        return Number(rows[0].last_serial);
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
        const { rows } = await client.query(
          'SELECT id, backup_code, created_at, created_by_id, created_by_name, environment_mode, scope, record_counts, checksum_sha256, status, notes FROM backups ORDER BY created_at DESC',
        );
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
        const { rows } = await client.query(
          'SELECT id, backup_code, created_at, created_by_id, created_by_name, environment_mode, scope, record_counts, checksum_sha256, status, notes FROM backups WHERE id=$1',
          [id],
        );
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

      revokeUserSessions: async (userId) => {
        await client.query(
          'UPDATE user_sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL',
          [userId],
        );
      },

      findLatestOtpForEmail: async (email: string, purpose: OtpPurpose): Promise<EmailVerificationOtpRecord | null> => {
        const { rows } = await client.query(
          `SELECT * FROM email_verification_otps
           WHERE LOWER(email) = LOWER($1) AND purpose = $2
           ORDER BY created_at DESC
           LIMIT 1
           FOR UPDATE`,
          [email.trim().toLowerCase(), purpose],
        );
        const r = rows[0];
        if (!r) return null;
        return {
          id: String(r.id),
          purpose: r.purpose as OtpPurpose,
          email: String(r.email),
          userId: (r.user_id as string | null) ?? null,
          pendingName: (r.pending_name as string | null) ?? null,
          pendingPhone: (r.pending_phone as string | null) ?? null,
          pendingPasswordHash: (r.pending_password_hash as string | null) ?? null,
          otpHash: String(r.otp_hash),
          attempts: Number(r.attempts),
          maxAttempts: Number(r.max_attempts),
          expiresAt: toIso(r.expires_at),
          consumedAt: r.consumed_at ? toIso(r.consumed_at) : null,
          invalidatedAt: r.invalidated_at ? toIso(r.invalidated_at) : null,
          resendAvailableAt: toIso(r.resend_available_at),
          requestedIp: String(r.requested_ip ?? ''),
          createdAt: toIso(r.created_at),
        };
      },
      invalidateActiveOtps: async (email: string, purpose: OtpPurpose, nowIso: string) => {
        await client.query(
          `UPDATE email_verification_otps
           SET invalidated_at = $3
           WHERE LOWER(email) = LOWER($1)
             AND purpose = $2
             AND consumed_at IS NULL
             AND invalidated_at IS NULL`,
          [email.trim().toLowerCase(), purpose, nowIso],
        );
      },
      insertEmailOtp: async (otp) => {
        await client.query(
          `INSERT INTO email_verification_otps (
             id, purpose, email, user_id, pending_name, pending_phone, pending_password_hash,
             otp_hash, attempts, max_attempts, expires_at, consumed_at, invalidated_at,
             resend_available_at, requested_ip, created_at
           )
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [
            otp.id,
            otp.purpose,
            otp.email.trim().toLowerCase(),
            otp.userId,
            otp.pendingName,
            otp.pendingPhone,
            otp.pendingPasswordHash,
            otp.otpHash,
            otp.attempts,
            otp.maxAttempts,
            otp.expiresAt,
            otp.consumedAt,
            otp.invalidatedAt,
            otp.resendAvailableAt,
            otp.requestedIp,
            otp.createdAt,
          ],
        );
      },
      updateEmailOtp: async (otp) => {
        await client.query(
          `UPDATE email_verification_otps
           SET attempts=$2, consumed_at=$3, invalidated_at=$4
           WHERE id=$1`,
          [otp.id, otp.attempts, otp.consumedAt, otp.invalidatedAt],
        );
      },

      insertPasswordResetToken: async (token) => {
        await client.query(
          `INSERT INTO password_reset_tokens (
             id, user_id, token_hash, purpose, expires_at, used_at, requested_ip, created_at
           )
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [
            token.id,
            token.userId,
            token.tokenHash,
            token.purpose,
            token.expiresAt,
            token.usedAt,
            token.requestedIp,
            token.createdAt,
          ],
        );
      },
      findPasswordResetTokenByHash: async (tokenHash): Promise<PasswordResetTokenRecord | null> => {
        const { rows } = await client.query(
          'SELECT * FROM password_reset_tokens WHERE token_hash = $1 LIMIT 1 FOR UPDATE',
          [tokenHash],
        );
        const r = rows[0];
        if (!r) return null;
        return {
          id: String(r.id),
          userId: String(r.user_id),
          tokenHash: String(r.token_hash),
          purpose: r.purpose as PasswordResetTokenRecord['purpose'],
          expiresAt: toIso(r.expires_at),
          usedAt: r.used_at ? toIso(r.used_at) : null,
          requestedIp: String(r.requested_ip ?? ''),
          createdAt: toIso(r.created_at),
        };
      },
      markPasswordResetTokenUsed: async (id, usedAtIso) => {
        await client.query('UPDATE password_reset_tokens SET used_at = $2 WHERE id = $1', [
          id,
          usedAtIso,
        ]);
      },
      invalidateActiveResetTokensForUser: async (userId, usedAtIso) => {
        await client.query(
          'UPDATE password_reset_tokens SET used_at = $2 WHERE user_id = $1 AND used_at IS NULL',
          [userId, usedAtIso],
        );
      },

      insertRecoveryEvent: async (event) => {
        await client.query(
          `INSERT INTO account_recovery_events (
             id, user_id, email, event_type, success, ip_address, reason, created_at
           )
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [
            event.id,
            event.userId,
            event.email.trim().toLowerCase(),
            event.eventType,
            event.success,
            event.ipAddress,
            event.reason,
            event.createdAt,
          ],
        );
      },
      listRecoveryEvents: async (limit = 200): Promise<AccountRecoveryEventRecord[]> => {
        const { rows } = await client.query(
          'SELECT * FROM account_recovery_events ORDER BY created_at DESC LIMIT $1',
          [Math.min(Math.max(1, limit), 1000)],
        );
        return rows.map((r) => ({
          id: String(r.id),
          userId: (r.user_id as string | null) ?? null,
          email: String(r.email),
          eventType: String(r.event_type),
          success: Boolean(r.success),
          ipAddress: String(r.ip_address ?? ''),
          reason: String(r.reason ?? ''),
          createdAt: toIso(r.created_at),
        }));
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
      `SELECT s.*, u.id AS u_id, u.user_code, u.name, u.email, u.phone, u.password_hash, u.role, u.legacy_role, u.permissions, u.is_main_admin, u.status,
              u.date_of_birth, u.gender, u.address, u.area_location, u.emergency_contact_name, u.emergency_contact_phone,
              u.profile_photo_path, u.profile_photo_mime, u.profile_photo_updated_at, u.must_change_password, u.email_verified_at,
              u.permission_version, u.last_login, u.created_at AS u_created_at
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
        role: toCanonicalRole(String(r.role ?? 'EMPLOYEE')),
        legacyRole: (r.legacy_role as string | null) ?? null,
        permissions: normalizePermissions(
          (r.permissions as string[] | undefined) ?? [],
          toCanonicalRole(String(r.role ?? 'EMPLOYEE')),
        ),
        isMainAdmin: r.is_main_admin,
        status: r.status,
        dateOfBirth: (r.date_of_birth as string | null) ?? null,
        gender: ((r.gender as string | undefined) ?? '') as StoredUserRecord['gender'],
        address: String(r.address ?? ''),
        areaLocation: String(r.area_location ?? ''),
        emergencyContactName: String(r.emergency_contact_name ?? ''),
        emergencyContactPhone: String(r.emergency_contact_phone ?? ''),
        profilePhotoPath: (r.profile_photo_path as string | null) ?? null,
        profilePhotoMime: (r.profile_photo_mime as string | null) ?? null,
        profilePhotoUpdatedAt: r.profile_photo_updated_at ? toIso(r.profile_photo_updated_at) : null,
        mustChangePassword: Boolean(r.must_change_password),
        emailVerifiedAt: r.email_verified_at ? toIso(r.email_verified_at) : null,
        permissionVersion: Number(r.permission_version ?? 1),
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

  async exportBackupSnapshot(): Promise<ErpDataset> {
    return this.withTransaction(async (tx) => {
      const settings = await tx.getSettings();
      const users = await tx.listUsers();
      return {
        schemaVersion: 2,
        settings,
        mainAdminClaimed: await tx.isMainAdminClaimed(),
        users,
        staff: await tx.listStaff(),
        cabins: await tx.listCabins(),
        doctors: await tx.listDoctors(),
        expenseCategories: await tx.listExpenseCategories(),
        machines: await tx.listMachines(),
        seminars: await tx.listSeminars(),
        seminarRegistrations: await tx.listSeminarRegistrations(),
        leadActivities: await tx.listLeadActivities(),
        patients: await tx.listPatients(),
        serviceEnrollments: await tx.listServiceEnrollments(),
        treatments: await tx.listTreatments(),
        sessions: await tx.listSessions(),
        detoxSessions: await tx.listDetoxSessions(),
        dietCards: await tx.listDietCards(),
        dietDailyLogs: await tx.listDietDailyLogs(),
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
      const rawSnapshot = rows[0].snapshot_data as ErpDataset;
      if (storedChecksum !== 'demo-initial-checksum-verified') {
        const computed = computeSha256(rawSnapshot);
        if (computed !== storedChecksum) {
          throw new Error('Backup integrity check failed: SHA-256 checksum mismatch.');
        }
      }

      const snapshot = upcastBackupSnapshot(rawSnapshot);

      // Clear mutable domain tables in FK-safe order (preserving immutable audit_logs, backups, and active super-admin session)
      await client.query('DELETE FROM diet_daily_logs');
      await client.query('DELETE FROM diet_cards');
      await client.query('DELETE FROM detox_sessions');
      await client.query('DELETE FROM installment_plans');
      await client.query('DELETE FROM refunds');
      await client.query('DELETE FROM payments');
      await client.query('DELETE FROM expenses');
      await client.query('DELETE FROM appointments');
      await client.query('DELETE FROM eecp_sessions');
      await client.query('UPDATE eecp_treatments SET service_enrollment_id = NULL');
      await client.query('DELETE FROM service_enrollments');
      await client.query('DELETE FROM eecp_treatments');
      await client.query('DELETE FROM seminar_lead_activities');
      await client.query('DELETE FROM seminar_registrations');
      await client.query('DELETE FROM seminars');
      await client.query('DELETE FROM patients');
      await client.query('DELETE FROM bank_providers');
      await client.query('DELETE FROM mfs_providers');
      await client.query('DELETE FROM eecp_machines');
      await client.query('DELETE FROM doctors');
      await client.query('DELETE FROM cabins');
      await client.query('DELETE FROM expense_categories');
      await client.query('DELETE FROM staff_profiles');

      await client.query("SELECT pg_advisory_xact_lock(hashtext('lid_super_admin_setup'))");

      const existingPrimaryRes = await client.query<{ id: string }>(
        'SELECT id FROM users WHERE is_main_admin = TRUE LIMIT 1',
      );
      const existingPrimaryId = existingPrimaryRes.rows[0]?.id ?? null;

      // Never hard-delete Primary or Secondary SUPER_ADMIN accounts during backup restoration.
      const snapshotUserIds = (snapshot.users ?? []).map((u) => u.id);
      await client.query(
        "DELETE FROM users WHERE is_main_admin = FALSE AND role <> 'SUPER_ADMIN' AND NOT (id = ANY($1::text[]))",
        [snapshotUserIds],
      );

      // Safely deactivate Secondary Super Admins that are absent from the restored snapshot
      // (preserving their rows & audit history) only when another active SUPER_ADMIN remains.
      await client.query(
        `UPDATE users
            SET status = 'Inactive',
                permission_version = permission_version + 1,
                updated_at = NOW()
          WHERE is_main_admin = FALSE
            AND role = 'SUPER_ADMIN'
            AND status = 'Active'
            AND NOT (id = ANY($1::text[]))
            AND EXISTS (
              SELECT 1 FROM users keep_sa
              WHERE keep_sa.role = 'SUPER_ADMIN'
                AND keep_sa.status = 'Active'
                AND (keep_sa.is_main_admin = TRUE OR keep_sa.id = ANY($1::text[]))
            )`,
        [snapshotUserIds],
      );

      // Prevent a backup snapshot from reassigning Primary ownership to a different user row.
      const sanitizedUsers = (snapshot.users ?? []).map((u) => {
        if (existingPrimaryId && u.id !== existingPrimaryId && u.isMainAdmin) {
          return { ...u, isMainAdmin: false };
        }
        return u;
      });
      const safeSnapshot = { ...snapshot, users: sanitizedUsers };

      const s = safeSnapshot.settings;
      const enforcedMode = isProductionRuntime() ? 'production' : s.environmentMode;
      await client.query(
        `UPDATE clinic_settings SET
          clinic_name=$1, address=$2, phone=$3, email=$4, operating_hours_start=$5,
          operating_hours_end=$6, appointment_duration_minutes=$7, patient_id_prefix=$8,
          receipt_prefix=$9, default_package_fee_paisa=$10, max_sessions_per_package=$11,
          default_session_durations=$12::jsonb, payment_deadline_days=$13, free_consultation_days=$14,
          session_timeout_minutes=$15, enforce_duplicate_trx_id_check=$16,
          require_follow_up_reminder_alerts=$17, backup_retention_days=$18,
          environment_mode=$19, updated_at=NOW()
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
          s.maxSessionsPerPackage,
          JSON.stringify(
            s.defaultSessionDurations ?? { session1: 20, session2: 40, session3Plus: 60 },
          ),
          s.paymentDeadlineDays ?? 45,
          s.freeConsultationDays ?? 30,
          s.sessionTimeoutMinutes,
          s.enforceDuplicateTrxIdCheck,
          s.requireFollowUpReminderAlerts,
          s.backupRetentionDays,
          enforcedMode,
        ],
      );

      await this.insertFullDatasetRows(client, safeSnapshot, {
        skipSettings: true,
        includeBackups: false,
      });

      await client.query("DELETE FROM user_sessions WHERE user_id IN (SELECT id FROM users WHERE status <> 'Active')");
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
