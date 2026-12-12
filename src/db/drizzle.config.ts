import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';
import { resolvePostgresEnvConfig } from './pool.ts';

dotenv.config();

const resolved = resolvePostgresEnvConfig(process.env, true);
if (!resolved.poolConfig) {
  throw new Error(
    'PostgreSQL credentials are not configured. Set DATABASE_URL or PGHOST/PGDATABASE/PGUSER/PGPASSWORD (or SQL_HOST/SQL_DB_NAME/SQL_USER/SQL_PASSWORD).',
  );
}

const dbCredentials = resolved.poolConfig.connectionString
  ? {
      url: resolved.poolConfig.connectionString,
    }
  : {
      host: String(resolved.poolConfig.host),
      port: Number(resolved.poolConfig.port ?? 5432),
      user: String(resolved.poolConfig.user),
      password: String(resolved.poolConfig.password),
      database: String(resolved.poolConfig.database),
      ssl: resolved.sslEnabled,
    };

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './src/db/migrations',
  dialect: 'postgresql',
  schemaFilter: ['public'],
  dbCredentials,
  verbose: true,
});
