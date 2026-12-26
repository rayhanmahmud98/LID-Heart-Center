import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolConfig } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _lidPostgresPool: Pool | undefined;
}

export type PostgresConfigSource = 'DATABASE_URL' | 'PG*' | 'SQL_*' | 'none';

export interface ResolvedPostgresConfig {
  source: PostgresConfigSource;
  poolConfig: PoolConfig | null;
  sslEnabled: boolean;
}

function resolveSslFromMode(mode: string | undefined): boolean | { rejectUnauthorized: boolean } {
  if (!mode) return false;
  const normalized = mode.trim().toLowerCase();
  if (normalized === 'disable' || normalized === 'false' || normalized === '0') {
    return false;
  }
  if (normalized === 'no-verify' || normalized === 'allow') {
    return { rejectUnauthorized: false };
  }
  // require, verify-ca, verify-full, true
  return { rejectUnauthorized: true };
}

export function resolvePostgresEnvConfig(
  env: Record<string, string | undefined> = process.env,
  preferAdminCreds = false,
): ResolvedPostgresConfig {
  const databaseUrl = env['DATABASE_URL']?.trim();
  if (databaseUrl) {
    let urlSslMode: string | undefined;
    try {
      const parsed = new URL(databaseUrl);
      urlSslMode = parsed.searchParams.get('sslmode') ?? undefined;
    } catch {
      urlSslMode = undefined;
    }
    const ssl = resolveSslFromMode(urlSslMode ?? env['PGSSLMODE'] ?? env['SQL_SSL']);
    return {
      source: 'DATABASE_URL',
      sslEnabled: Boolean(ssl),
      poolConfig: {
        connectionString: databaseUrl,
        ...(ssl ? { ssl } : {}),
        max: 15,
        connectionTimeoutMillis: 15000,
      },
    };
  }

  const pgHost = env['PGHOST']?.trim();
  const pgDatabase = env['PGDATABASE']?.trim();
  const pgUser = env['PGUSER']?.trim();
  const pgPassword = env['PGPASSWORD'];

  if (pgHost && pgDatabase && pgUser && pgPassword) {
    const ssl = resolveSslFromMode(env['PGSSLMODE'] ?? env['SQL_SSL']);
    return {
      source: 'PG*',
      sslEnabled: Boolean(ssl),
      poolConfig: {
        host: pgHost,
        port: env['PGPORT'] ? Number(env['PGPORT']) : 5432,
        user: pgUser,
        password: pgPassword,
        database: pgDatabase,
        ssl,
        max: 15,
        connectionTimeoutMillis: 15000,
      },
    };
  }

  const sqlHost = env['SQL_HOST']?.trim();
  const sqlDbName = env['SQL_DB_NAME']?.trim();
  const sqlUser = (preferAdminCreds ? env['SQL_ADMIN_USER'] ?? env['SQL_USER'] : env['SQL_USER'])?.trim();
  const sqlPassword = preferAdminCreds
    ? env['SQL_ADMIN_PASSWORD'] ?? env['SQL_PASSWORD']
    : env['SQL_PASSWORD'];

  if (sqlHost && sqlDbName && sqlUser && sqlPassword) {
    const ssl = resolveSslFromMode(env['SQL_SSL']);
    return {
      source: 'SQL_*',
      sslEnabled: Boolean(ssl),
      poolConfig: {
        host: sqlHost,
        port: env['SQL_PORT'] ? Number(env['SQL_PORT']) : 5432,
        user: sqlUser,
        password: sqlPassword,
        database: sqlDbName,
        ssl,
        max: 15,
        connectionTimeoutMillis: 15000,
      },
    };
  }

  return {
    source: 'none',
    poolConfig: null,
    sslEnabled: false,
  };
}

export function getPostgresConfigInfo(env: Record<string, string | undefined> = process.env): {
  configured: boolean;
  source: PostgresConfigSource;
  sslEnabled: boolean;
} {
  const resolved = resolvePostgresEnvConfig(env);
  return {
    configured: Boolean(resolved.poolConfig),
    source: resolved.source,
    sslEnabled: resolved.sslEnabled,
  };
}

export function isPostgresConfigured(): boolean {
  return Boolean(resolvePostgresEnvConfig().poolConfig);
}

export function getPostgresPool(): Pool | null {
  const resolved = resolvePostgresEnvConfig();
  if (!resolved.poolConfig) {
    return null;
  }

  if (!global._lidPostgresPool) {
    global._lidPostgresPool = new Pool(resolved.poolConfig);

    global._lidPostgresPool.on('error', (err) => {
      console.error('Unexpected PostgreSQL pool error:', err.message);
    });
  }

  return global._lidPostgresPool;
}

export function getDb() {
  const pool = getPostgresPool();
  if (!pool) return null;
  return drizzle(pool, { schema });
}

export async function closePostgresPool(): Promise<void> {
  const pool = global._lidPostgresPool;
  if (!pool) return;
  global._lidPostgresPool = undefined;
  await pool.end();
}

