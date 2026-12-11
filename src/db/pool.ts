import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _lidPostgresPool: Pool | undefined;
}

export function isPostgresConfigured(): boolean {
  return Boolean(
    process.env['SQL_HOST'] &&
      process.env['SQL_USER'] &&
      process.env['SQL_PASSWORD'] &&
      process.env['SQL_DB_NAME'],
  );
}

export function getPostgresPool(): Pool | null {
  if (!isPostgresConfigured()) {
    return null;
  }

  if (!global._lidPostgresPool) {
    global._lidPostgresPool = new Pool({
      host: process.env['SQL_HOST'],
      port: process.env['SQL_PORT'] ? Number(process.env['SQL_PORT']) : 5432,
      user: process.env['SQL_USER'],
      password: process.env['SQL_PASSWORD'],
      database: process.env['SQL_DB_NAME'],
      ssl: process.env['SQL_SSL'] === 'true' ? { rejectUnauthorized: true } : false,
      max: 15,
      connectionTimeoutMillis: 15000,
    });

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
