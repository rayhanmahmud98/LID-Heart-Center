import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createApiApp } from './app.ts';
import {
  PRODUCTION_DB_UNAVAILABLE_MESSAGE,
  isAiStudioPreviewUrl,
  resetEnvWarningsForTesting,
  resolveRuntimeEnvironment,
} from './env.ts';
import { getRepository, setRepositoryForTesting } from './store/index.ts';
import { PostgresRepository } from './store/postgresStore.ts';

function withEnv<T>(overrides: Record<string, string | undefined>, fn: () => Promise<T> | T) {
  const keys = [
    'APP_ENV',
    'ERP_ENV_MODE',
    'NODE_ENV',
    'APP_URL',
    'DATABASE_URL',
    'PGHOST',
    'PGDATABASE',
    'PGUSER',
    'PGPASSWORD',
    'SQL_HOST',
    'SQL_DB_NAME',
    'SQL_USER',
    'SQL_PASSWORD',
  ];
  const saved: Record<string, string | undefined> = {};
  for (const k of keys) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetEnvWarningsForTesting();
  const restore = () => {
    setRepositoryForTesting(null);
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  };
  try {
    const out = fn();
    if (out && typeof (out as Promise<T>).then === 'function') {
      return (out as Promise<T>).finally(restore);
    }
    restore();
    return out;
  } catch (err) {
    restore();
    throw err;
  }
}

async function fetchHealth() {
  const app = createApiApp({ disableRateLimit: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/health`);
    const body = (await res.json()) as {
      ok: boolean;
      storage: {
        mode: string;
        postgresConfigured: boolean;
        postgresConnected: boolean;
        runtimeEnvironment: string;
        environmentMode: string;
        notice: string;
      };
    };
    return { status: res.status, body };
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
}

test('NODE_ENV=production alone is never treated as proof of a production deployment', () => {
  assert.equal(resolveRuntimeEnvironment({ NODE_ENV: 'production' }), 'development');
  assert.equal(
    resolveRuntimeEnvironment({
      NODE_ENV: 'production',
      APP_URL: 'https://ais-pre-abc123.asia-southeast1.run.app',
    }),
    'preview',
  );
  assert.equal(
    isAiStudioPreviewUrl('https://ais-dev-ccb6v323aegyhvc5jml4nu-501963355242.asia-southeast1.run.app'),
    true,
  );
  assert.equal(isAiStudioPreviewUrl('https://erp.lidheartcenter.com'), false);
  assert.equal(isAiStudioPreviewUrl('https://lid-heart-center.onrender.com'), false);
});

test('PREVIEW cannot accidentally activate when production or PostgreSQL config is present', () => {
  // Explicit APP_ENV=preview with PostgreSQL configured fails closed to production
  assert.equal(
    resolveRuntimeEnvironment({
      APP_ENV: 'preview',
      DATABASE_URL: 'postgresql://user:pass@db.example.com:5432/lid_heart_erp',
    }),
    'production',
  );

  // Explicit APP_ENV=production always wins even on a preview-shaped APP_URL
  assert.equal(
    resolveRuntimeEnvironment({
      APP_ENV: 'production',
      APP_URL: 'https://ais-dev-abc123.asia-southeast1.run.app',
    }),
    'production',
  );

  // Legacy ERP_ENV_MODE=production still enforces production
  assert.equal(
    resolveRuntimeEnvironment({
      ERP_ENV_MODE: 'production',
      APP_ENV: 'preview',
    }),
    'production',
  );

  // Unknown/typo APP_ENV fails closed to production
  assert.equal(resolveRuntimeEnvironment({ APP_ENV: 'prod-typo' }), 'production');

  // Unset APP_ENV with DATABASE_URL configured fails closed to production
  assert.equal(
    resolveRuntimeEnvironment({
      DATABASE_URL: 'postgresql://user:pass@db.example.com:5432/lid_heart_erp',
    }),
    'production',
  );
});

test('PREVIEW environment uses Temporary Preview Memory without requiring PostgreSQL', async () => {
  await withEnv(
    {
      APP_ENV: 'preview',
      NODE_ENV: 'production',
    },
    async () => {
      setRepositoryForTesting(null);
      const { status, body } = await fetchHealth();
      assert.equal(status, 200);
      assert.equal(body.ok, true);
      assert.equal(body.storage.runtimeEnvironment, 'preview');
      assert.equal(body.storage.mode, 'memory-preview');
      assert.equal(body.storage.postgresConfigured, false);
      assert.equal(body.storage.postgresConnected, false);
      assert.match(body.storage.notice, /preview/i);
      assert.match(body.storage.notice, /restart/i);
    },
  );
});

test('Local DEVELOPMENT environment uses Local Development Storage without mislabeling as PRODUCTION', async () => {
  await withEnv(
    {
      APP_ENV: 'development',
      NODE_ENV: 'development',
    },
    async () => {
      setRepositoryForTesting(null);
      const { status, body } = await fetchHealth();
      assert.equal(status, 200);
      assert.equal(body.ok, true);
      assert.equal(body.storage.runtimeEnvironment, 'development');
      assert.equal(body.storage.mode, 'memory-preview');
      assert.equal(body.storage.postgresConfigured, false);
      assert.match(body.storage.notice, /Local development storage/i);
    },
  );
});

test('PRODUCTION without database fails safely with HTTP 503 and never falls back to memory', async () => {
  await withEnv(
    {
      APP_ENV: 'production',
      NODE_ENV: 'production',
    },
    async () => {
      setRepositoryForTesting(null);
      const repo = getRepository();
      const repoStatus = await repo.getStorageStatus();
      assert.equal(repoStatus.mode, 'postgresql');
      assert.equal(repoStatus.runtimeEnvironment, 'production');
      assert.equal(repoStatus.postgresConnected, false);
      assert.equal(repoStatus.notice, PRODUCTION_DB_UNAVAILABLE_MESSAGE);

      const { status, body } = await fetchHealth();
      assert.equal(status, 503);
      assert.equal(body.ok, false);
      assert.equal(body.storage.mode, 'postgresql');
      assert.equal(body.storage.runtimeEnvironment, 'production');
      assert.equal(body.storage.notice, PRODUCTION_DB_UNAVAILABLE_MESSAGE);
    },
  );
});

test('PRODUCTION with connected PostgreSQL reports PostgreSQL Connected and HTTP 200', async () => {
  await withEnv(
    {
      APP_ENV: 'production',
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://user:pass@db.example.com:5432/lid_heart_erp',
    },
    async () => {
      const mockPool = {
        query: async (sql: string) => {
          if (sql.includes('SELECT environment_mode')) {
            return { rows: [{ environment_mode: 'production' }] };
          }
          return { rows: [] };
        },
        connect: async () => ({
          query: async () => ({ rows: [] }),
          release: () => undefined,
        }),
      };
      const pgRepo = new PostgresRepository(mockPool as never);
      // Mark initialized so this unit test verifies connected status reporting cleanly
      (pgRepo as unknown as { initPromise: Promise<void> }).initPromise = Promise.resolve();
      setRepositoryForTesting(pgRepo);

      const { status, body } = await fetchHealth();
      assert.equal(status, 200);
      assert.equal(body.ok, true);
      assert.equal(body.storage.runtimeEnvironment, 'production');
      assert.equal(body.storage.mode, 'postgresql');
      assert.equal(body.storage.postgresConfigured, true);
      assert.equal(body.storage.postgresConnected, true);
      assert.equal(body.storage.notice, 'Connected to PostgreSQL.');
    },
  );
});
