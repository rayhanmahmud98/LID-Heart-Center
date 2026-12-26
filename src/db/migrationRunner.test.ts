import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool, PoolClient } from 'pg';
import {
  evaluateExistingSchemaAdoption,
  loadMigrationsFromDisk,
  MIGRATION_DEFINITIONS,
  MigrationSchemaInconsistencyError,
  runPostgresMigrations,
  stripOuterTransactionStatements,
  type ExistingSchemaSnapshot,
} from './migrationRunner.ts';
import { PostgresRepository } from '../server/store/postgresStore.ts';

interface SimulatedMigrationRow {
  filename: string;
  checksum_sha256: string;
  adopted: boolean;
}

function buildSnapshotForMigrations(filenames: string[]): ExistingSchemaSnapshot {
  const tables = new Set<string>();
  const columns = new Set<string>();
  const constraints = new Set<string>();
  const indexes = new Set<string>();
  const triggers = new Set<string>();

  for (const def of MIGRATION_DEFINITIONS) {
    if (!filenames.includes(def.filename)) continue;
    for (const t of def.expectedSchema.tables) tables.add(t);
    for (const [t, c] of def.expectedSchema.columns) columns.add(`${t}.${c}`);
    for (const [t, k] of def.expectedSchema.constraints) constraints.add(`${t}.${k}`);
    for (const i of def.expectedSchema.indexes) indexes.add(i);
    for (const [t, tr] of def.expectedSchema.triggers) triggers.add(`${t}.${tr}`);
  }

  return { tables, columns, constraints, indexes, triggers };
}

/**
 * Stateful PostgreSQL mock pool/client that enforces real PostgreSQL transaction state:
 * - Tracks `inTransaction` and `txAborted` (throws SQLSTATE 25P02 if any query runs in an aborted tx except ROLLBACK).
 * - Buffers `schema_migrations` inserts until `COMMIT` and discards them on `ROLLBACK`.
 * - Answers `information_schema` and `pg_catalog` introspection queries from the simulated schema snapshot.
 */
function createStatefulMockPgPool(options: {
  initialSnapshot?: ExistingSchemaSnapshot;
  initialApplied?: SimulatedMigrationRow[];
  failOnMigrationSubstring?: { substring: string; code: string; message: string };
  settingsRowCount?: number;
} = {}) {
  const snapshot: ExistingSchemaSnapshot = options.initialSnapshot ?? {
    tables: new Set<string>(),
    columns: new Set<string>(),
    constraints: new Set<string>(),
    indexes: new Set<string>(),
    triggers: new Set<string>(),
  };

  let committedMigrations: SimulatedMigrationRow[] = [...(options.initialApplied ?? [])];
  const executedSql: Array<{ sql: string; params?: unknown[] }> = [];
  const migrationSqlExecutions: string[] = [];
  const releaseCalls: Array<Error | undefined> = [];

  const pool = {
    connect: async () => {
      let inTx = false;
      let txAborted = false;
      let pendingMigrations: SimulatedMigrationRow[] = [];

      const client = {
        query: async (sql: string, params?: unknown[]) => {
          const trimmed = sql.trim();
          executedSql.push({ sql: trimmed, params });

          if (/^ROLLBACK$/i.test(trimmed)) {
            inTx = false;
            txAborted = false;
            pendingMigrations = [];
            return { rows: [] };
          }

          if (txAborted) {
            const err = new Error(
              'current transaction is aborted, commands ignored until end of transaction block',
            ) as Error & { code?: string };
            err.code = '25P02';
            throw err;
          }

          if (/^BEGIN$/i.test(trimmed)) {
            inTx = true;
            txAborted = false;
            pendingMigrations = [];
            return { rows: [] };
          }

          if (/^COMMIT$/i.test(trimmed)) {
            if (inTx) {
              for (const row of pendingMigrations) {
                if (!committedMigrations.some((m) => m.filename === row.filename)) {
                  committedMigrations.push(row);
                }
              }
            }
            inTx = false;
            txAborted = false;
            pendingMigrations = [];
            return { rows: [] };
          }

          // Simulate a mid-migration failure inside an open transaction
          if (
            options.failOnMigrationSubstring &&
            trimmed.includes(options.failOnMigrationSubstring.substring)
          ) {
            if (inTx) txAborted = true;
            const err = new Error(options.failOnMigrationSubstring.message) as Error & {
              code?: string;
            };
            err.code = options.failOnMigrationSubstring.code;
            throw err;
          }

          // Track actual migration SQL file execution BEFORE introspection query matchers
          // (0002_service_expansion.sql itself references pg_constraint inside DO $$ blocks)
          if (
            trimmed.includes('PostgreSQL Initial Migration (0001)') ||
            trimmed.includes('Service Expansion & Role Consolidation Migration (0002)') ||
            trimmed.includes('Self-Service User Profile Fields Migration (0003)') ||
            trimmed.includes('Auth & Account Security Upgrade Migration (0004)') ||
            trimmed.includes('Harden Main Admin / SUPER_ADMIN Protection Trigger (0005)') ||
            trimmed.includes('Multi-Super-Admin Hierarchy & Permission Versioning (0006)') ||
            trimmed.includes('Money Receipt & Expense Voucher Redesign Migration (0007)')
          ) {
            migrationSqlExecutions.push(trimmed);
            return { rows: [] };
          }

          if (/SELECT filename, checksum_sha256 FROM schema_migrations/i.test(trimmed)) {
            return {
              rows: committedMigrations.map((r) => ({
                filename: r.filename,
                checksum_sha256: r.checksum_sha256,
              })),
            };
          }

          if (/INSERT INTO schema_migrations/i.test(trimmed)) {
            const row: SimulatedMigrationRow = {
              filename: String(params?.[0] ?? ''),
              checksum_sha256: String(params?.[1] ?? ''),
              adopted: /VALUES \(\$1, \$2, TRUE\)/i.test(trimmed),
            };
            if (inTx) {
              pendingMigrations.push(row);
            } else if (!committedMigrations.some((m) => m.filename === row.filename)) {
              committedMigrations.push(row);
            }
            return { rows: [] };
          }

          if (/FROM information_schema\.tables/i.test(trimmed)) {
            return {
              rows: Array.from(snapshot.tables).map((table_name) => ({ table_name })),
            };
          }

          if (/FROM information_schema\.columns/i.test(trimmed)) {
            return {
              rows: Array.from(snapshot.columns).map((key) => {
                const [table_name, column_name] = key.split('.');
                return { table_name, column_name };
              }),
            };
          }

          if (/FROM pg_constraint/i.test(trimmed)) {
            return {
              rows: Array.from(snapshot.constraints).map((key) => {
                const [table_name, constraint_name] = key.split('.');
                return { table_name, constraint_name };
              }),
            };
          }

          if (/FROM pg_indexes/i.test(trimmed)) {
            return {
              rows: Array.from(snapshot.indexes).map((index_name) => ({ index_name })),
            };
          }

          if (/FROM pg_trigger/i.test(trimmed)) {
            return {
              rows: Array.from(snapshot.triggers).map((key) => {
                const [table_name, trigger_name] = key.split('.');
                return { table_name, trigger_name };
              }),
            };
          }

          if (/SELECT COUNT\(\*\)::int AS cnt FROM clinic_settings/i.test(trimmed)) {
            return { rows: [{ cnt: options.settingsRowCount ?? 1 }] };
          }

          if (/SELECT environment_mode FROM clinic_settings/i.test(trimmed)) {
            return { rows: [{ environment_mode: 'production' }] };
          }

          return { rows: [] };
        },
        release: (err?: Error) => {
          releaseCalls.push(err);
        },
      } as unknown as PoolClient;

      return client;
    },
    query: async (sql: string) => {
      if (/SELECT environment_mode FROM clinic_settings/i.test(sql)) {
        return { rows: [{ environment_mode: 'production' }] };
      }
      return { rows: [] };
    },
  } as unknown as Pool;

  return {
    pool,
    executedSql,
    migrationSqlExecutions,
    releaseCalls,
    getCommittedMigrations: () => [...committedMigrations],
  };
}

test('stripOuterTransactionStatements removes only top-level BEGIN/COMMIT while preserving PL/pgSQL blocks and comments', () => {
  const sample = `-- Migration Header\n\nBEGIN;\nCREATE OR REPLACE FUNCTION f() RETURNS TRIGGER AS $$\nBEGIN\n  RETURN NEW;\nEND;\n$$ LANGUAGE plpgsql;\nDO $$\nBEGIN\n  PERFORM 1;\nEND $$;\nCOMMIT;\n`;
  const stripped = stripOuterTransactionStatements(sample);
  assert.ok(stripped.includes('-- Migration Header'));
  assert.equal(/^\s*BEGIN;/m.test(stripped), false);
  assert.equal(/^\s*COMMIT;/m.test(stripped), false);
  assert.ok(stripped.includes('RETURNS TRIGGER AS $$\nBEGIN\n  RETURN NEW;\nEND;'));
  assert.ok(stripped.includes('DO $$\nBEGIN\n  PERFORM 1;\nEND $$;'));

  // All migration files on disk must already omit outer BEGIN/COMMIT
  const loaded = loadMigrationsFromDisk();
  assert.equal(loaded.length, 7);
  for (const m of loaded) {
    assert.equal(/^\s*BEGIN\s*;/im.test(m.rawSql), false, `${m.filename} should not contain top-level BEGIN;`);
    assert.equal(/^\s*COMMIT\s*;/im.test(m.rawSql), false, `${m.filename} should not contain top-level COMMIT;`);
  }
});

test('Fresh database runs 0001–0007 atomically and repeated startups never rerun completed migrations', async () => {
  const sim = createStatefulMockPgPool();

  // Startup #1 (fresh database)
  const repo1 = new PostgresRepository(sim.pool);
  const status1 = await repo1.getStorageStatus();
  assert.equal(status1.postgresConnected, true);
  assert.equal(sim.migrationSqlExecutions.length, 7);
  assert.deepEqual(
    sim.getCommittedMigrations().map((m) => ({ filename: m.filename, adopted: m.adopted })),
    [
      { filename: '0001_initial_schema.sql', adopted: false },
      { filename: '0002_service_expansion.sql', adopted: false },
      { filename: '0003_user_profile_fields.sql', adopted: false },
      { filename: '0004_auth_security_upgrade.sql', adopted: false },
      { filename: '0005_harden_main_admin_trigger.sql', adopted: false },
      { filename: '0006_multi_super_admin.sql', adopted: false },
      { filename: '0007_receipt_voucher_redesign.sql', adopted: false },
    ],
  );
  // Each migration executed inside its own atomic BEGIN ... INSERT schema_migrations ... COMMIT
  const beginCount = sim.executedSql.filter((q) => /^BEGIN$/i.test(q.sql)).length;
  const commitCount = sim.executedSql.filter((q) => /^COMMIT$/i.test(q.sql)).length;
  assert.equal(beginCount, 7);
  assert.equal(commitCount, 7);

  // Startup #2 & #3 (simulating application restarts / multiple Render instances)
  const repo2 = new PostgresRepository(sim.pool);
  const status2 = await repo2.getStorageStatus();
  assert.equal(status2.postgresConnected, true);

  const repo3 = new PostgresRepository(sim.pool);
  const status3 = await repo3.getStorageStatus();
  assert.equal(status3.postgresConnected, true);

  // Zero additional migration SQL executions across repeated startups
  assert.equal(sim.migrationSqlExecutions.length, 7);
  assert.ok(sim.releaseCalls.every((r) => r === undefined));
});

test('Pre-existing Render database (0001 + 0002 present, schema_migrations empty) adopts 0001 & 0002 and runs ONLY 0003, 0004, 0005, and 0006', async () => {
  const existing0001And0002 = buildSnapshotForMigrations([
    '0001_initial_schema.sql',
    '0002_service_expansion.sql',
  ]);
  // Confirm the Render constraint is present in the simulated pre-existing DB
  assert.ok(
    existing0001And0002.constraints.has('clinic_settings.chk_clinic_settings_payment_deadline_days'),
  );

  const sim = createStatefulMockPgPool({ initialSnapshot: existing0001And0002 });

  const repo1 = new PostgresRepository(sim.pool);
  const status1 = await repo1.getStorageStatus();
  assert.equal(status1.postgresConnected, true);

  // 0001 and 0002 were adopted (NOT re-executed), and ONLY 0003, 0004, 0005, 0006, and 0007 ran!
  assert.equal(sim.migrationSqlExecutions.length, 5);
  assert.ok(sim.migrationSqlExecutions[0].includes('0003'));
  assert.ok(sim.migrationSqlExecutions[1].includes('0004'));
  assert.ok(sim.migrationSqlExecutions[2].includes('0005'));
  assert.ok(sim.migrationSqlExecutions[3].includes('0006'));
  assert.ok(sim.migrationSqlExecutions[4].includes('0007'));

  assert.deepEqual(
    sim.getCommittedMigrations().map((m) => ({ filename: m.filename, adopted: m.adopted })),
    [
      { filename: '0001_initial_schema.sql', adopted: true },
      { filename: '0002_service_expansion.sql', adopted: true },
      { filename: '0003_user_profile_fields.sql', adopted: false },
      { filename: '0004_auth_security_upgrade.sql', adopted: false },
      { filename: '0005_harden_main_admin_trigger.sql', adopted: false },
      { filename: '0006_multi_super_admin.sql', adopted: false },
      { filename: '0007_receipt_voucher_redesign.sql', adopted: false },
    ],
  );

  // Subsequent startup must not execute ANY migration
  const repo2 = new PostgresRepository(sim.pool);
  const status2 = await repo2.getStorageStatus();
  assert.equal(status2.postgresConnected, true);
  assert.equal(sim.migrationSqlExecutions.length, 5);
});

test('Pre-existing database (0001–0004 present, schema_migrations empty) adopts 0001–0004 and applies ONLY 0005 and 0006 without dropping triggers', async () => {
  const fullSnapshot = buildSnapshotForMigrations([
    '0001_initial_schema.sql',
    '0002_service_expansion.sql',
    '0003_user_profile_fields.sql',
    '0004_auth_security_upgrade.sql',
  ]);
  const sim = createStatefulMockPgPool({ initialSnapshot: fullSnapshot });
  const client = await sim.pool.connect();

  const summary = await runPostgresMigrations(client);
  assert.deepEqual(summary.adopted, [
    '0001_initial_schema.sql',
    '0002_service_expansion.sql',
    '0003_user_profile_fields.sql',
    '0004_auth_security_upgrade.sql',
  ]);
  assert.deepEqual(summary.applied, [
    '0005_harden_main_admin_trigger.sql',
    '0006_multi_super_admin.sql',
    '0007_receipt_voucher_redesign.sql',
  ]);
  assert.equal(sim.migrationSqlExecutions.length, 3);
  for (const execSql of sim.migrationSqlExecutions.slice(0, 2)) {
    assert.ok(execSql.includes('CREATE OR REPLACE FUNCTION protect_main_admin_account()'));
    const execNoComments = execSql.replace(/--[^\n]*/g, '');
    assert.equal(/DROP\s+TRIGGER/i.test(execNoComments), false);
    assert.equal(/DISABLE\s+TRIGGER/i.test(execNoComments), false);
  }
});

test('Incomplete or inconsistent pre-existing schema halts initialization and reports exact missing objects without rerunning migrations', async () => {
  // Simulate partial 0002 (chk_clinic_settings_payment_deadline_days exists, but diet_cards & expenses.category_id are missing)
  const partialSnapshot = buildSnapshotForMigrations([
    '0001_initial_schema.sql',
    '0002_service_expansion.sql',
  ]);
  const mutableTables = new Set(partialSnapshot.tables);
  mutableTables.delete('diet_cards');
  const mutableColumns = new Set(partialSnapshot.columns);
  mutableColumns.delete('expenses.category_id');

  const inconsistentSnapshot: ExistingSchemaSnapshot = {
    ...partialSnapshot,
    tables: mutableTables,
    columns: mutableColumns,
  };

  assert.throws(
    () => evaluateExistingSchemaAdoption(inconsistentSnapshot, MIGRATION_DEFINITIONS),
    (err: unknown) => {
      assert.ok(err instanceof MigrationSchemaInconsistencyError);
      assert.equal(err.migrationFilename, '0002_service_expansion.sql');
      assert.ok(err.missingObjects.includes('table:diet_cards'));
      assert.ok(err.missingObjects.includes('column:expenses.category_id'));
      return true;
    },
  );

  const sim = createStatefulMockPgPool({ initialSnapshot: inconsistentSnapshot });
  const client = await sim.pool.connect();
  await assert.rejects(
    () => runPostgresMigrations(client),
    MigrationSchemaInconsistencyError,
  );
  // Must NOT adopt or rerun any migration
  assert.equal(sim.migrationSqlExecutions.length, 0);
  assert.equal(sim.getCommittedMigrations().length, 0);

  // Also test out-of-order inconsistency: 0001 + 0003 present while 0002 is absent
  const outOfOrderSnapshot = buildSnapshotForMigrations([
    '0001_initial_schema.sql',
    '0003_user_profile_fields.sql',
  ]);
  assert.throws(
    () => evaluateExistingSchemaAdoption(outOfOrderSnapshot, MIGRATION_DEFINITIONS),
    (err: unknown) => {
      assert.ok(err instanceof MigrationSchemaInconsistencyError);
      assert.equal(err.migrationFilename, '0002_service_expansion.sql');
      return true;
    },
  );
});

test('Failed migration rolls back cleanly, never records applied status, avoids 25P02 on unlock, and logs filename + SQLSTATE', async () => {
  const sim = createStatefulMockPgPool({
    failOnMigrationSubstring: {
      substring: 'Service Expansion & Role Consolidation Migration (0002)',
      code: '42710',
      message:
        'constraint "chk_clinic_settings_payment_deadline_days" for relation "clinic_settings" already exists',
    },
  });

  const capturedErrors: string[] = [];
  const origError = console.error;
  console.error = (...args: unknown[]) => {
    capturedErrors.push(args.map((a) => String(a)).join(' '));
  };

  try {
    const repo = new PostgresRepository(sim.pool);
    const status = await repo.getStorageStatus();
    assert.equal(status.postgresConnected, false);

    // 0001 committed atomically; 0002 failed & rolled back so it is NOT in schema_migrations
    assert.deepEqual(
      sim.getCommittedMigrations().map((m) => m.filename),
      ['0001_initial_schema.sql'],
    );

    // ROLLBACK executed before pg_advisory_unlock so ZERO 25P02 errors occurred
    const rollbackIdx = sim.executedSql.findIndex((q) => /^ROLLBACK$/i.test(q.sql));
    const unlockIdx = sim.executedSql.findIndex((q) => q.sql.includes('pg_advisory_unlock'));
    assert.ok(rollbackIdx > -1, 'Expected explicit ROLLBACK after migration failure');
    assert.ok(unlockIdx > rollbackIdx, 'Expected pg_advisory_unlock to run cleanly after ROLLBACK');

    // Original error, migration filename, and SQLSTATE logged — and ZERO 25P02 aborted-tx errors!
    assert.ok(
      capturedErrors.some(
        (line) =>
          line.includes('0002_service_expansion.sql') &&
          line.includes('42710') &&
          line.includes('chk_clinic_settings_payment_deadline_days'),
      ),
      'Expected log containing failed migration filename and SQLSTATE 42710',
    );
    assert.equal(
      capturedErrors.some((line) => line.includes('25P02') || line.includes('advisory unlock failed')),
      false,
      'Connection must not remain in aborted transaction state (25P02)',
    );
    assert.deepEqual(sim.releaseCalls, [undefined]);
  } finally {
    console.error = origError;
  }
});

test('Pre-0006 adoption still requires uq_single_super_admin, while post-0006 adoption succeeds after uq_single_super_admin is dropped', () => {
  // Pre-0006 DB (0001–0005 present, 0006 NOT present) missing uq_single_super_admin -> MUST reject
  const pre0006MissingIdx = buildSnapshotForMigrations([
    '0001_initial_schema.sql',
    '0002_service_expansion.sql',
    '0003_user_profile_fields.sql',
    '0004_auth_security_upgrade.sql',
    '0005_harden_main_admin_trigger.sql',
  ]);
  const preIndexes = new Set(pre0006MissingIdx.indexes);
  preIndexes.delete('uq_single_super_admin');
  assert.throws(
    () =>
      evaluateExistingSchemaAdoption(
        { ...pre0006MissingIdx, indexes: preIndexes },
        MIGRATION_DEFINITIONS,
      ),
    (err: unknown) => {
      assert.ok(err instanceof MigrationSchemaInconsistencyError);
      assert.equal(err.migrationFilename, '0002_service_expansion.sql');
      assert.ok(err.missingObjects.includes('index:uq_single_super_admin'));
      return true;
    },
  );

  // Post-0006 DB (0001–0006 present, uq_single_super_admin intentionally dropped) -> MUST adopt all 6 cleanly
  const post0006Snapshot = buildSnapshotForMigrations([
    '0001_initial_schema.sql',
    '0002_service_expansion.sql',
    '0003_user_profile_fields.sql',
    '0004_auth_security_upgrade.sql',
    '0005_harden_main_admin_trigger.sql',
    '0006_multi_super_admin.sql',
  ]);
  const postIndexes = new Set(post0006Snapshot.indexes);
  postIndexes.delete('uq_single_super_admin');
  const result = evaluateExistingSchemaAdoption(
    { ...post0006Snapshot, indexes: postIndexes },
    MIGRATION_DEFINITIONS,
  );
  assert.deepEqual(result.adoptFilenames, [
    '0001_initial_schema.sql',
    '0002_service_expansion.sql',
    '0003_user_profile_fields.sql',
    '0004_auth_security_upgrade.sql',
    '0005_harden_main_admin_trigger.sql',
    '0006_multi_super_admin.sql',
  ]);
});
