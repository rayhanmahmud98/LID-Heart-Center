import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PoolClient } from 'pg';

export interface MigrationExpectedSchema {
  tables: readonly string[];
  columns: ReadonlyArray<readonly [table: string, column: string]>;
  constraints: ReadonlyArray<readonly [table: string, constraint: string]>;
  indexes: readonly string[];
  triggers: ReadonlyArray<readonly [table: string, trigger: string]>;
}

export interface MigrationDefinition {
  filename: string;
  expectedSchema: MigrationExpectedSchema;
  droppedIndexes?: readonly string[];
}

export interface LoadedMigration extends MigrationDefinition {
  rawSql: string;
  executableSql: string;
  checksumSha256: string;
}

export interface ExistingSchemaSnapshot {
  tables: ReadonlySet<string>;
  columns: ReadonlySet<string>; // "table.column"
  constraints: ReadonlySet<string>; // "table.constraint_name"
  indexes: ReadonlySet<string>; // "index_name"
  triggers: ReadonlySet<string>; // "table.trigger_name"
}

export interface SchemaVerificationResult {
  filename: string;
  totalExpected: number;
  presentObjects: string[];
  missingObjects: string[];
}

export interface MigrationRunSummary {
  adopted: string[];
  applied: string[];
  skipped: string[];
}

export class MigrationSchemaInconsistencyError extends Error {
  readonly migrationFilename: string;
  readonly presentCount: number;
  readonly totalExpectedCount: number;
  readonly missingObjects: string[];

  constructor(
    message: string,
    details: {
      migrationFilename: string;
      presentCount: number;
      totalExpectedCount: number;
      missingObjects: string[];
    },
  ) {
    super(message);
    this.name = 'MigrationSchemaInconsistencyError';
    this.migrationFilename = details.migrationFilename;
    this.presentCount = details.presentCount;
    this.totalExpectedCount = details.totalExpectedCount;
    this.missingObjects = details.missingObjects;
  }
}

export const MIGRATION_DEFINITIONS: readonly MigrationDefinition[] = [
  {
    filename: '0001_initial_schema.sql',
    expectedSchema: {
      tables: [
        'clinic_settings',
        'users',
        'user_sessions',
        'staff_profiles',
        'eecp_machines',
        'seminars',
        'patients',
        'seminar_registrations',
        'seminar_lead_activities',
        'eecp_treatments',
        'eecp_sessions',
        'appointments',
        'bank_providers',
        'mfs_providers',
        'payments',
        'installment_plans',
        'refunds',
        'expenses',
        'audit_logs',
        'backups',
      ],
      columns: [],
      constraints: [],
      indexes: [
        'uq_eecp_completed_session_per_treatment',
        'uq_payments_provider_trx_id',
        'uq_single_main_admin',
        'idx_users_role',
        'idx_users_status',
        'idx_user_sessions_user',
        'idx_staff_department',
        'idx_seminars_date',
        'idx_patients_phone',
        'idx_patients_name',
        'idx_patients_status',
        'idx_seminar_reg_seminar',
        'idx_seminar_reg_lead_status',
        'idx_seminar_reg_phone',
        'idx_treatments_patient',
        'idx_eecp_sessions_treatment',
        'idx_eecp_sessions_date',
        'idx_appointments_date',
        'idx_appointments_machine_date',
        'idx_payments_patient',
        'idx_payments_status',
        'idx_expenses_date',
        'idx_expenses_status',
        'idx_audit_module',
        'idx_audit_timestamp',
        'idx_audit_record',
      ],
      triggers: [
        ['audit_logs', 'trg_audit_logs_immutable'],
        ['users', 'trg_protect_main_admin'],
      ],
    },
  },
  {
    filename: '0002_service_expansion.sql',
    expectedSchema: {
      tables: [
        'cabins',
        'doctors',
        'expense_categories',
        'service_enrollments',
        'detox_sessions',
        'diet_cards',
        'diet_daily_logs',
      ],
      columns: [
        ['users', 'legacy_role'],
        ['clinic_settings', 'default_session_durations'],
        ['clinic_settings', 'payment_deadline_days'],
        ['clinic_settings', 'free_consultation_days'],
        ['eecp_machines', 'cabin_id'],
        ['eecp_machines', 'model'],
        ['eecp_machines', 'serial_number'],
        ['eecp_machines', 'updated_at'],
        ['patients', 'assigned_doctor_record_id'],
        ['patients', 'first_consultation_date'],
        ['eecp_treatments', 'protocol_version'],
        ['eecp_treatments', 'doctor_id'],
        ['eecp_treatments', 'payment_deadline_date'],
        ['eecp_treatments', 'original_payment_deadline_date'],
        ['eecp_treatments', 'service_enrollment_id'],
        ['eecp_sessions', 'protocol_version'],
        ['eecp_sessions', 'expected_duration_minutes'],
        ['eecp_sessions', 'doctor_record_id'],
        ['appointments', 'cabin_id'],
        ['appointments', 'doctor_record_id'],
        ['appointments', 'service_enrollment_id'],
        ['appointments', 'service_type'],
        ['appointments', 'session_number'],
        ['appointments', 'fee_policy_applied'],
        ['appointments', 'consultation_fee_paisa'],
        ['appointments', 'fee_waived'],
        ['appointments', 'fee_waiver_reason'],
        ['payments', 'service_enrollment_id'],
        ['payments', 'service_type'],
        ['payments', 'appointment_id'],
        ['installment_plans', 'service_enrollment_id'],
        ['installment_plans', 'is_legacy'],
        ['refunds', 'service_enrollment_id'],
        ['refunds', 'service_type'],
        ['refunds', 'appointment_id'],
        ['expenses', 'category_id'],
      ],
      constraints: [
        ['users', 'chk_users_role'],
        ['clinic_settings', 'chk_clinic_settings_max_sessions'],
        ['clinic_settings', 'chk_clinic_settings_payment_deadline_days'],
        ['clinic_settings', 'chk_clinic_settings_free_consultation_days'],
        ['eecp_machines', 'chk_eecp_machines_status'],
        ['eecp_treatments', 'chk_eecp_treatments_protocol_version'],
        ['eecp_treatments', 'chk_eecp_treatments_total_target'],
        ['eecp_treatments', 'chk_eecp_treatments_completed_bound'],
        ['eecp_treatments', 'fk_eecp_treatments_service_enrollment'],
        ['service_enrollments', 'chk_service_enrollment_target_sessions'],
        ['service_enrollments', 'chk_service_enrollment_completed_bound'],
        ['eecp_sessions', 'chk_eecp_sessions_protocol_version'],
        ['eecp_sessions', 'chk_eecp_sessions_number'],
        ['eecp_sessions', 'chk_eecp_sessions_v2_duration'],
        ['appointments', 'chk_appointments_eecp_requires_machine'],
        ['appointments', 'chk_appointments_service_type'],
        ['appointments', 'chk_appointments_fee_policy'],
        ['appointments', 'chk_appointments_consultation_fee'],
        ['payments', 'chk_payments_parent_link'],
        ['payments', 'chk_payments_service_type'],
        ['installment_plans', 'chk_installments_parent_link'],
        ['refunds', 'chk_refunds_parent_link'],
        ['refunds', 'chk_refunds_service_type'],
      ],
      indexes: [
        'uq_single_super_admin',
        'uq_detox_completed_session_per_enrollment',
        'uq_diet_daily_log_card_date',
        'idx_cabins_type_status',
        'idx_doctors_status',
        'idx_doctors_staff_profile',
        'idx_expense_categories_status',
        'idx_service_enrollments_patient',
        'idx_service_enrollments_service_status',
        'idx_service_enrollments_deadline',
        'idx_detox_sessions_enrollment',
        'idx_detox_sessions_date',
        'idx_diet_cards_enrollment',
        'idx_diet_cards_patient',
        'idx_diet_daily_logs_patient_date',
        'idx_appointments_cabin_date',
        'idx_appointments_doctor_date',
        'idx_payments_enrollment',
        'idx_installments_enrollment',
        'idx_refunds_enrollment',
        'idx_expenses_category',
      ],
      triggers: [],
    },
  },
  {
    filename: '0003_user_profile_fields.sql',
    expectedSchema: {
      tables: [],
      columns: [
        ['users', 'date_of_birth'],
        ['users', 'gender'],
        ['users', 'address'],
        ['users', 'area_location'],
        ['users', 'emergency_contact_name'],
        ['users', 'emergency_contact_phone'],
        ['users', 'profile_photo_path'],
        ['users', 'profile_photo_mime'],
        ['users', 'profile_photo_updated_at'],
      ],
      constraints: [],
      indexes: [],
      triggers: [],
    },
  },
  {
    filename: '0004_auth_security_upgrade.sql',
    expectedSchema: {
      tables: [
        'email_verification_otps',
        'password_reset_tokens',
        'account_recovery_events',
      ],
      columns: [
        ['users', 'must_change_password'],
        ['users', 'email_verified_at'],
      ],
      constraints: [
        ['email_verification_otps', 'chk_email_otp_purpose'],
        ['email_verification_otps', 'chk_email_otp_attempts'],
        ['password_reset_tokens', 'chk_password_reset_purpose'],
      ],
      indexes: [
        'idx_email_otp_email_purpose',
        'idx_email_otp_expires',
        'idx_password_reset_user',
        'idx_password_reset_expires',
        'idx_recovery_events_email',
        'idx_recovery_events_created',
      ],
      triggers: [],
    },
  },
  {
    filename: '0005_harden_main_admin_trigger.sql',
    expectedSchema: {
      tables: [],
      columns: [],
      constraints: [],
      indexes: [],
      triggers: [],
    },
  },
  {
    filename: '0006_multi_super_admin.sql',
    expectedSchema: {
      tables: [],
      columns: [['users', 'permission_version']],
      constraints: [['users', 'chk_users_permission_version_positive']],
      indexes: [],
      triggers: [],
    },
    droppedIndexes: ['uq_single_super_admin'],
  },
  {
    filename: '0007_receipt_voucher_redesign.sql',
    expectedSchema: {
      tables: ['document_sequences'],
      columns: [
        ['payments', 'received_by_code'],
        ['payments', 'referring_doctor_name'],
        ['payments', 'print_count'],
        ['payments', 'last_printed_at'],
        ['expenses', 'cash_source'],
        ['expenses', 'payee_phone'],
        ['expenses', 'recorded_by_code'],
        ['expenses', 'print_count'],
        ['expenses', 'last_printed_at'],
        ['clinic_settings', 'logo_url'],
        ['clinic_settings', 'voucher_prefix'],
        ['clinic_settings', 'receipt_header_subtitle'],
        ['clinic_settings', 'receipt_footer_text'],
        ['clinic_settings', 'voucher_footer_text'],
        ['clinic_settings', 'default_print_mode'],
        ['clinic_settings', 'receipt_signature_label'],
        ['clinic_settings', 'voucher_prepared_label'],
        ['clinic_settings', 'voucher_received_label'],
        ['clinic_settings', 'voucher_approved_label'],
      ],
      constraints: [
        ['document_sequences', 'chk_document_sequences_doc_type'],
        ['document_sequences', 'chk_document_sequences_last_serial_nonneg'],
        ['document_sequences', 'chk_document_sequences_business_date'],
        ['payments', 'chk_payments_print_count_nonneg'],
        ['expenses', 'chk_expenses_cash_source'],
        ['expenses', 'chk_expenses_print_count_nonneg'],
        ['clinic_settings', 'chk_clinic_settings_default_print_mode'],
      ],
      indexes: [],
      triggers: [],
    },
  },
];

/**
 * Strips top-level leading `BEGIN;` and trailing `COMMIT;` statements from a migration file
 * while preserving header comments and any inner PL/pgSQL `BEGIN ... END;` blocks.
 * This ensures the migration runner controls a single atomic transaction encompassing
 * both the migration DDL/DML and the `schema_migrations` tracking INSERT.
 */
export function stripOuterTransactionStatements(sql: string): string {
  const withoutLeadingBegin = sql.replace(
    /^((?:\s*--[^\n]*\r?\n|\s*\r?\n)*)BEGIN\s*;\s*/i,
    '$1',
  );
  return withoutLeadingBegin.replace(
    /\s*COMMIT\s*;(\s*(?:--[^\n]*(?:\r?\n|$)|\s)*)$/i,
    '$1',
  );
}

export function computeMigrationChecksum(sql: string): string {
  return crypto.createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex');
}

export function loadMigrationsFromDisk(
  migrationsDir = path.resolve(process.cwd(), 'src/db/migrations'),
  definitions: readonly MigrationDefinition[] = MIGRATION_DEFINITIONS,
): LoadedMigration[] {
  return definitions.map((def) => {
    const filePath = path.resolve(migrationsDir, def.filename);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Required PostgreSQL migration file not found: ${def.filename}`);
    }
    const rawSql = fs.readFileSync(filePath, 'utf8');
    const executableSql = stripOuterTransactionStatements(rawSql);
    return {
      ...def,
      rawSql,
      executableSql,
      checksumSha256: computeMigrationChecksum(executableSql),
    };
  });
}

export function verifyMigrationSchema(
  migration: MigrationDefinition,
  snapshot: ExistingSchemaSnapshot,
  supersededIndexes: ReadonlySet<string> = new Set(),
): SchemaVerificationResult {
  const presentObjects: string[] = [];
  const missingObjects: string[] = [];
  const exp = migration.expectedSchema;

  for (const table of exp.tables) {
    const label = `table:${table}`;
    if (snapshot.tables.has(table)) presentObjects.push(label);
    else missingObjects.push(label);
  }

  for (const [table, column] of exp.columns) {
    const key = `${table}.${column}`;
    const label = `column:${key}`;
    if (snapshot.columns.has(key)) presentObjects.push(label);
    else missingObjects.push(label);
  }

  for (const [table, constraint] of exp.constraints) {
    const key = `${table}.${constraint}`;
    const label = `constraint:${key}`;
    if (snapshot.constraints.has(key)) presentObjects.push(label);
    else missingObjects.push(label);
  }

  for (const indexName of exp.indexes) {
    if (supersededIndexes.has(indexName) && !snapshot.indexes.has(indexName)) {
      continue;
    }
    const label = `index:${indexName}`;
    if (snapshot.indexes.has(indexName)) presentObjects.push(label);
    else missingObjects.push(label);
  }

  for (const [table, trigger] of exp.triggers) {
    const key = `${table}.${trigger}`;
    const label = `trigger:${key}`;
    if (snapshot.triggers.has(key)) presentObjects.push(label);
    else missingObjects.push(label);
  }

  return {
    filename: migration.filename,
    totalExpected: presentObjects.length + missingObjects.length,
    presentObjects,
    missingObjects,
  };
}

/**
 * Determines which migrations are already completely applied in an existing database whose
 * `schema_migrations` table is empty.
 *
 * - Fresh empty database (zero known objects exist): returns `{ adoptFilenames: [] }`.
 * - Pre-existing database with a contiguous prefix of migrations 100% present: returns those
 *   filenames for safe adoption into `schema_migrations`.
 * - Incomplete or inconsistent schema (partial migration objects, or later migration objects
 *   present when an earlier migration is absent): throws `MigrationSchemaInconsistencyError`
 *   reporting the exact missing objects so initialization stops instead of blindly rerunning.
 */
export function evaluateExistingSchemaAdoption(
  snapshot: ExistingSchemaSnapshot,
  migrations: readonly MigrationDefinition[],
): { adoptFilenames: string[]; verifications: SchemaVerificationResult[] } {
  // Indexes intentionally dropped by a later migration (e.g. uq_single_super_admin in 0006)
  // are only treated as superseded when ALL expected objects of that later migration are present.
  // Pre-0006 databases still strictly require uq_single_super_admin.
  const supersededIndexes = new Set<string>();
  for (const m of migrations) {
    if (!m.droppedIndexes || m.droppedIndexes.length === 0) continue;
    const check = verifyMigrationSchema(m, snapshot);
    if (check.totalExpected > 0 && check.missingObjects.length === 0) {
      for (const idx of m.droppedIndexes) {
        supersededIndexes.add(idx);
      }
    }
  }

  const verifications = migrations.map((m) =>
    verifyMigrationSchema(m, snapshot, supersededIndexes),
  );
  const anyKnownObjectPresent = verifications.some((v) => v.presentObjects.length > 0);

  if (!anyKnownObjectPresent) {
    return { adoptFilenames: [], verifications };
  }

  const adoptFilenames: string[] = [];
  let reachedPendingBoundary = false;

  for (let i = 0; i < verifications.length; i++) {
    const v = verifications[i];
    const hasCompleteLaterMigration = verifications
      .slice(i + 1)
      .some((later) => later.totalExpected > 0 && later.missingObjects.length === 0);
    const isComplete =
      v.missingObjects.length === 0 && (v.totalExpected > 0 || hasCompleteLaterMigration);
    const isUntouched = v.presentObjects.length === 0;

    if (!reachedPendingBoundary) {
      if (isComplete) {
        adoptFilenames.push(v.filename);
      } else if (isUntouched) {
        reachedPendingBoundary = true;
      } else {
        throw new MigrationSchemaInconsistencyError(
          `Existing PostgreSQL schema is partially migrated or inconsistent for "${v.filename}" ` +
            `(${v.presentObjects.length}/${v.totalExpected} expected objects present). ` +
            `Refusing to blindly rerun migrations. Missing objects: ${v.missingObjects.join(', ')}`,
          {
            migrationFilename: v.filename,
            presentCount: v.presentObjects.length,
            totalExpectedCount: v.totalExpected,
            missingObjects: v.missingObjects,
          },
        );
      }
    } else if (!isUntouched) {
      const priorPending = verifications.find(
        (prev) => !adoptFilenames.includes(prev.filename),
      );
      throw new MigrationSchemaInconsistencyError(
        `Existing PostgreSQL schema is inconsistent: objects from "${v.filename}" exist ` +
          `(${v.presentObjects.length}/${v.totalExpected} present) while earlier migration ` +
          `"${priorPending?.filename ?? 'unknown'}" is not complete. ` +
          `Refusing to blindly rerun migrations. Missing from "${priorPending?.filename ?? 'unknown'}": ` +
          `${(priorPending?.missingObjects ?? []).join(', ')}`,
        {
          migrationFilename: priorPending?.filename ?? v.filename,
          presentCount: priorPending?.presentObjects.length ?? 0,
          totalExpectedCount: priorPending?.totalExpected ?? 0,
          missingObjects: priorPending?.missingObjects ?? v.missingObjects,
        },
      );
    }
  }

  return { adoptFilenames, verifications };
}

export async function inspectExistingSchema(client: PoolClient): Promise<ExistingSchemaSnapshot> {
  const [tablesRes, columnsRes, constraintsRes, indexesRes, triggersRes] = await Promise.all([
    client.query<{ table_name: string }>(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = current_schema()
         AND table_type = 'BASE TABLE'`,
    ),
    client.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema = current_schema()`,
    ),
    client.query<{ table_name: string; constraint_name: string }>(
      `SELECT t.relname AS table_name, c.conname AS constraint_name
       FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       WHERE n.nspname = current_schema()`,
    ),
    client.query<{ index_name: string }>(
      `SELECT indexname AS index_name
       FROM pg_indexes
       WHERE schemaname = current_schema()`,
    ),
    client.query<{ table_name: string; trigger_name: string }>(
      `SELECT t.relname AS table_name, tg.tgname AS trigger_name
       FROM pg_trigger tg
       JOIN pg_class t ON t.oid = tg.tgrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       WHERE n.nspname = current_schema()
         AND NOT tg.tgisinternal`,
    ),
  ]);

  return {
    tables: new Set(tablesRes.rows.map((r) => r.table_name)),
    columns: new Set(columnsRes.rows.map((r) => `${r.table_name}.${r.column_name}`)),
    constraints: new Set(constraintsRes.rows.map((r) => `${r.table_name}.${r.constraint_name}`)),
    indexes: new Set(indexesRes.rows.map((r) => r.index_name)),
    triggers: new Set(triggersRes.rows.map((r) => `${r.table_name}.${r.trigger_name}`)),
  };
}

export interface RunMigrationsOptions {
  migrations?: LoadedMigration[];
  migrationsDir?: string;
  onStep?: (step: string) => void;
}

/**
 * Runs pending PostgreSQL migrations safely using persistent tracking in `schema_migrations`.
 * Caller MUST hold the session-level advisory lock before invoking this function.
 */
export async function runPostgresMigrations(
  client: PoolClient,
  options: RunMigrationsOptions = {},
): Promise<MigrationRunSummary> {
  const reportStep = options.onStep ?? (() => {});
  const migrations = options.migrations ?? loadMigrationsFromDisk(options.migrationsDir);

  reportStep('ensure_schema_migrations_table');
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename TEXT PRIMARY KEY,
      checksum_sha256 TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      adopted BOOLEAN NOT NULL DEFAULT FALSE
    )
  `);

  reportStep('read_schema_migrations');
  const existingRowsRes = await client.query<{
    filename: string;
    checksum_sha256: string;
  }>('SELECT filename, checksum_sha256 FROM schema_migrations ORDER BY filename ASC');

  const appliedMap = new Map<string, string>(
    existingRowsRes.rows.map((r) => [r.filename, r.checksum_sha256]),
  );

  const summary: MigrationRunSummary = {
    adopted: [],
    applied: [],
    skipped: [],
  };

  // When schema_migrations is empty, inspect the database before assuming migrations are pending
  if (appliedMap.size === 0) {
    reportStep('inspect_existing_schema');
    const snapshot = await inspectExistingSchema(client);
    const { adoptFilenames } = evaluateExistingSchemaAdoption(snapshot, migrations);

    if (adoptFilenames.length > 0) {
      reportStep('adopt_existing_migrations');
      const byName = new Map(migrations.map((m) => [m.filename, m]));
      await client.query('BEGIN');
      try {
        for (const filename of adoptFilenames) {
          const m = byName.get(filename)!;
          await client.query(
            `INSERT INTO schema_migrations (filename, checksum_sha256, adopted)
             VALUES ($1, $2, TRUE)
             ON CONFLICT (filename) DO NOTHING`,
            [m.filename, m.checksumSha256],
          );
        }
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch((rbErr) => {
          console.error(
            'PostgreSQL rollback failed while adopting existing migrations:',
            rbErr instanceof Error ? rbErr.stack ?? rbErr.message : rbErr,
          );
        });
        throw err;
      }

      for (const filename of adoptFilenames) {
        const m = byName.get(filename)!;
        appliedMap.set(filename, m.checksumSha256);
        summary.adopted.push(filename);
      }
      console.log(
        `Adopted verified pre-existing PostgreSQL migrations into schema_migrations: ${adoptFilenames.join(', ')}`,
      );
    }
  }

  // Execute only migrations not yet tracked in schema_migrations
  for (const migration of migrations) {
    if (appliedMap.has(migration.filename)) {
      const recordedChecksum = appliedMap.get(migration.filename);
      if (recordedChecksum && recordedChecksum !== migration.checksumSha256) {
        console.warn(
          `PostgreSQL migration "${migration.filename}" checksum differs from schema_migrations record; skipping already-applied migration.`,
        );
      }
      if (!summary.adopted.includes(migration.filename)) {
        summary.skipped.push(migration.filename);
      }
      continue;
    }

    reportStep(`migration:${migration.filename}`);
    await client.query('BEGIN');
    try {
      await client.query(migration.executableSql);
      await client.query(
        `INSERT INTO schema_migrations (filename, checksum_sha256, adopted)
         VALUES ($1, $2, FALSE)`,
        [migration.filename, migration.checksumSha256],
      );
      await client.query('COMMIT');
      appliedMap.set(migration.filename, migration.checksumSha256);
      summary.applied.push(migration.filename);
    } catch (err) {
      const pgCode = (err as { code?: string } | null)?.code;
      console.error(
        `PostgreSQL migration "${migration.filename}" failed${pgCode ? ` (SQLSTATE ${pgCode})` : ''}:`,
        err instanceof Error ? err.stack ?? err.message : err,
      );
      try {
        await client.query('ROLLBACK');
      } catch (rbErr) {
        console.error(
          `PostgreSQL rollback failed after migration "${migration.filename}" error:`,
          rbErr instanceof Error ? rbErr.stack ?? rbErr.message : rbErr,
        );
        (err as Error & { _connectionCompromised?: boolean })._connectionCompromised = true;
      }
      throw err;
    }
  }

  return summary;
}
