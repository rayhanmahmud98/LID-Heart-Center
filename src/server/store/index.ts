import { isPostgresConfigured } from '../../db/pool.ts';
import {
  PRODUCTION_DB_UNAVAILABLE_MESSAGE,
  isProductionRuntime,
  resolveRuntimeEnvironment,
} from '../env.ts';
import { MemoryPreviewRepository } from './memoryStore.ts';
import { PostgresRepository } from './postgresStore.ts';
import type { IClinicRepository, StorageStatus } from './types.ts';

export { isProductionRuntime, resolveRuntimeEnvironment };

export const SERVICE_UNAVAILABLE_MESSAGE = PRODUCTION_DB_UNAVAILABLE_MESSAGE;

export class DatabaseUnavailableError extends Error {
  readonly status = 503;
  readonly code = 'DATABASE_UNAVAILABLE';

  constructor(message = SERVICE_UNAVAILABLE_MESSAGE) {
    super(message);
    this.name = 'DatabaseUnavailableError';
  }
}

export function isDatabaseUnavailableError(err: unknown): err is DatabaseUnavailableError {
  if (err instanceof DatabaseUnavailableError) return true;
  if (!err || typeof err !== 'object') return false;
  return (err as { code?: unknown }).code === 'DATABASE_UNAVAILABLE';
}

export class UnavailablePostgresRepository implements IClinicRepository {
  async getStorageStatus(): Promise<StorageStatus> {
    return {
      mode: 'postgresql',
      postgresConfigured: false,
      postgresConnected: false,
      runtimeEnvironment: 'production',
      environmentMode: 'production',
      notice: PRODUCTION_DB_UNAVAILABLE_MESSAGE,
    };
  }

  private reject(): never {
    throw new DatabaseUnavailableError(SERVICE_UNAVAILABLE_MESSAGE);
  }

  async withTransaction(): Promise<never> {
    this.reject();
  }

  async createSession(): Promise<never> {
    this.reject();
  }

  async findActiveSessionByTokenHash(): Promise<never> {
    this.reject();
  }

  async revokeSession(): Promise<never> {
    this.reject();
  }

  async revokeUserSessions(): Promise<never> {
    this.reject();
  }

  async appendAuditLog(): Promise<never> {
    this.reject();
  }

  async exportBackupSnapshot(): Promise<never> {
    this.reject();
  }

  async restoreBackupSnapshot(): Promise<never> {
    this.reject();
  }
}

let singletonRepo: IClinicRepository | null = null;

export function getRepository(): IClinicRepository {
  if (!singletonRepo) {
    const runtimeEnv = resolveRuntimeEnvironment();
    if (isPostgresConfigured()) {
      singletonRepo = new PostgresRepository();
    } else if (runtimeEnv === 'production') {
      console.error(
        'PostgreSQL is not configured in production runtime (APP_ENV=production). Refusing to fall back to in-memory storage.',
      );
      singletonRepo = new UnavailablePostgresRepository();
    } else {
      singletonRepo = new MemoryPreviewRepository();
    }
  }
  return singletonRepo;
}

export function setRepositoryForTesting(repo: IClinicRepository | null): void {
  singletonRepo = repo;
}
