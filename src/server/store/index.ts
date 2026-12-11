import { isPostgresConfigured } from '../../db/pool.ts';
import { MemoryPreviewRepository } from './memoryStore.ts';
import { PostgresRepository } from './postgresStore.ts';
import type { IClinicRepository } from './types.ts';

let singletonRepo: IClinicRepository | null = null;

export function getRepository(): IClinicRepository {
  if (!singletonRepo) {
    singletonRepo = isPostgresConfigured()
      ? new PostgresRepository()
      : new MemoryPreviewRepository();
  }
  return singletonRepo;
}

export function setRepositoryForTesting(repo: IClinicRepository | null): void {
  singletonRepo = repo;
}
