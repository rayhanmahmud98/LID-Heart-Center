import { getPostgresConfigInfo } from '../db/pool.ts';

export type RuntimeEnvironment = 'preview' | 'development' | 'production';

const AI_STUDIO_PREVIEW_HOST_RE = /^ais-(?:dev|pre)-[a-z0-9-]+\.[a-z0-9-]+\.run\.app$/i;

export const PRODUCTION_DB_UNAVAILABLE_MESSAGE =
  'Production database unavailable. Contact your system administrator.';

/**
 * Checks whether APP_URL matches the Google AI Studio preview host pattern.
 * Used only as a fallback when APP_ENV is explicitly unset and no database is configured.
 */
export function isAiStudioPreviewUrl(appUrl: string | undefined): boolean {
  if (!appUrl) return false;
  try {
    const parsed = new URL(appUrl);
    return parsed.protocol === 'https:' && AI_STUDIO_PREVIEW_HOST_RE.test(parsed.hostname);
  } catch {
    return false;
  }
}

function normalizeAppEnvValue(raw: string | undefined): string {
  return (raw ?? '').trim().toLowerCase();
}

let warnedPreviewBlocked = false;

/**
 * Resolves the authoritative server-side runtime environment.
 *
 * Security invariants:
 * - NODE_ENV=production alone is NEVER treated as proof of a production deployment.
 * - Explicit APP_ENV=production or legacy ERP_ENV_MODE=production ALWAYS wins.
 * - APP_ENV=preview is rejected (fails closed to production) if PostgreSQL credentials
 *   are configured, preventing preview mode from activating on a real production deployment.
 * - Unknown/invalid APP_ENV values fail closed to production.
 * - Completely hosting-agnostic (no Render- or vendor-specific coupling).
 */
export function resolveRuntimeEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): RuntimeEnvironment {
  const explicit = normalizeAppEnvValue(env['APP_ENV']);
  const legacyMode = normalizeAppEnvValue(env['ERP_ENV_MODE']);
  const hasPg = getPostgresConfigInfo(env).configured;

  if (explicit === 'production' || legacyMode === 'production') {
    return 'production';
  }

  if (explicit === 'preview') {
    if (hasPg) {
      if (!warnedPreviewBlocked) {
        warnedPreviewBlocked = true;
        console.warn(
          'SECURITY WARNING: APP_ENV=preview refused because PostgreSQL is configured. Enforcing production runtime.',
        );
      }
      return 'production';
    }
    return 'preview';
  }

  if (explicit === 'development' || explicit === 'dev') {
    return 'development';
  }

  // Any unrecognized explicit APP_ENV value fails closed to production
  if (explicit !== '') {
    return 'production';
  }

  // APP_ENV is unset: never trust NODE_ENV=production alone.
  if (hasPg) {
    return 'production';
  }
  if (isAiStudioPreviewUrl(env['APP_URL'])) {
    return 'preview';
  }
  return 'development';
}

export function isProductionRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveRuntimeEnvironment(env) === 'production';
}

export function isPreviewRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveRuntimeEnvironment(env) === 'preview';
}

export function isDevelopmentRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveRuntimeEnvironment(env) === 'development';
}

export function resetEnvWarningsForTesting(): void {
  warnedPreviewBlocked = false;
}
