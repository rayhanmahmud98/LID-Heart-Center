import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { computeCsrfToken, hashSessionToken } from '../crypto.ts';
import {
  SERVICE_UNAVAILABLE_MESSAGE,
  getRepository,
  isDatabaseUnavailableError,
} from '../store/index.ts';
import type { StoredUserRecord } from '../seed/demoData.ts';
import {
  hasAnyPermission,
  hasPermission,
  isPrimarySuperAdmin,
  isSuperAdmin,
  normalizePermissions,
  toCanonicalRole,
} from '../../shared/rbac.ts';
import type { AuditLog, PermissionKey, UserRecord } from '../../shared/types.ts';

export const SESSION_COOKIE_NAME = 'lid_session';
export const CSRF_COOKIE_NAME = 'lid_csrf';

export interface AuthenticatedRequest extends Request {
  authUser?: UserRecord;
  authTokenHash?: string;
  authSource?: 'cookie' | 'bearer';
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const rawKey = part.slice(0, eqIdx).trim();
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!rawKey) continue;
    try {
      out[rawKey] = decodeURIComponent(rawVal);
    } catch {
      out[rawKey] = rawVal;
    }
  }
  return out;
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const fwdProto = req.headers['x-forwarded-proto'];
  if (typeof fwdProto === 'string') {
    return fwdProto.split(',')[0].trim().toLowerCase() === 'https';
  }
  return false;
}

function appendSetCookieHeaders(res: Response, cookies: string[]): void {
  const existing = res.getHeader('Set-Cookie');
  const prev = Array.isArray(existing)
    ? existing.map(String)
    : existing
      ? [String(existing)]
      : [];
  res.setHeader('Set-Cookie', [...prev, ...cookies]);
}

export function setSessionCookies(
  req: Request,
  res: Response,
  rawToken: string,
  tokenHash: string,
  maxAgeSeconds: number,
): void {
  const isHttps = isHttpsRequest(req);
  const crossSiteAttrs = isHttps ? '; Secure; SameSite=None; Partitioned' : '; SameSite=Lax';
  const maxAge = Math.max(60, Math.floor(maxAgeSeconds));
  const csrfToken = computeCsrfToken(tokenHash);
  appendSetCookieHeaders(res, [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}; Path=/; Max-Age=${maxAge}; HttpOnly${crossSiteAttrs}`,
    `${CSRF_COOKIE_NAME}=${encodeURIComponent(csrfToken)}; Path=/; Max-Age=${maxAge}${crossSiteAttrs}`,
  ]);
}

export function setCsrfCookie(
  req: Request,
  res: Response,
  tokenHash: string,
  maxAgeSeconds = 8 * 3600,
): void {
  const isHttps = isHttpsRequest(req);
  const crossSiteAttrs = isHttps ? '; Secure; SameSite=None; Partitioned' : '; SameSite=Lax';
  const maxAge = Math.max(60, Math.floor(maxAgeSeconds));
  const csrfToken = computeCsrfToken(tokenHash);
  appendSetCookieHeaders(res, [
    `${CSRF_COOKIE_NAME}=${encodeURIComponent(csrfToken)}; Path=/; Max-Age=${maxAge}${crossSiteAttrs}`,
  ]);
}

export function clearSessionCookies(req: Request, res: Response): void {
  const isHttps = isHttpsRequest(req);
  const crossSiteAttrs = isHttps ? '; Secure; SameSite=None; Partitioned' : '; SameSite=Lax';
  const expired = 'Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT';
  appendSetCookieHeaders(res, [
    `${SESSION_COOKIE_NAME}=; Path=/; ${expired}; HttpOnly${crossSiteAttrs}`,
    `${CSRF_COOKIE_NAME}=; Path=/; ${expired}${crossSiteAttrs}`,
  ]);
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const CSRF_BOOTSTRAP_PATHS = new Set([
  '/auth/login',
  '/auth/setup',
]);

const MUST_CHANGE_PASSWORD_ALLOWED_PATHS = new Set([
  '/api/auth/me',
  '/api/auth/session',
  '/api/auth/logout',
  '/api/auth/change-password',
]);

export async function csrfProtect(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }

  // 1. Validate Origin header when provided by browsers
  const originHeader = req.headers.origin;
  if (typeof originHeader === 'string' && originHeader.length > 0) {
    const fwdHost = req.headers['x-forwarded-host'];
    const expectedHost =
      typeof fwdHost === 'string' && fwdHost.length > 0
        ? fwdHost.split(',')[0].trim()
        : req.headers.host;
    try {
      const originHost = new URL(originHeader).host;
      if (expectedHost && originHost !== expectedHost) {
        try {
          await getRepository().appendAuditLog(
            buildAuditLog({
              user: null,
              action: 'ACCESS_DENIED',
              module: 'Auth',
              recordType: 'CsrfOrigin',
              recordId: req.originalUrl,
              description: `Blocked cross-origin mutation attempt (${req.method} ${req.originalUrl}) from origin ${originHost}.`,
              success: false,
              reason: 'Origin host mismatch',
              ipAddress: getClientIp(req),
            }),
          );
        } catch {
          // Non-fatal if audit log fails before DB init
        }
        res.status(403).json({ error: 'Cross-origin request rejected.' });
        return;
      }
    } catch {
      res.status(403).json({ error: 'Invalid Origin header.' });
      return;
    }
  }

  // 2. Cookie-authenticated state mutations require X-Requested-With + valid X-CSRF-Token
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME]?.trim();
  if (cookieToken && !CSRF_BOOTSTRAP_PATHS.has(req.path)) {
    const xRequestedWith = String(req.headers['x-requested-with'] ?? '');
    const csrfHeader = String(req.headers['x-csrf-token'] ?? '').trim();
    const expectedCsrf = computeCsrfToken(hashSessionToken(cookieToken));

    if (
      xRequestedWith !== 'XMLHttpRequest' ||
      !timingSafeHexEqual(csrfHeader, expectedCsrf)
    ) {
      try {
        await getRepository().appendAuditLog(
          buildAuditLog({
            user: null,
            action: 'ACCESS_DENIED',
            module: 'Auth',
            recordType: 'CsrfToken',
            recordId: req.originalUrl,
            description: `Blocked mutation without valid CSRF token (${req.method} ${req.originalUrl}).`,
            success: false,
            reason:
              xRequestedWith !== 'XMLHttpRequest'
                ? 'Missing X-Requested-With header'
                : 'Invalid or missing X-CSRF-Token header',
            ipAddress: getClientIp(req),
          }),
        );
      } catch {
        // Non-fatal
      }
      res.status(403).json({ error: 'CSRF validation failed. Please refresh and try again.' });
      return;
    }
  }

  next();
}

export function sanitizeUser(u: StoredUserRecord): UserRecord {
  const {
    passwordHash: _omitted,
    profilePhotoPath,
    profilePhotoMime: _mimeOmitted,
    ...safe
  } = u;
  const canonicalRole = toCanonicalRole(safe.role);
  const photoVersion = safe.profilePhotoUpdatedAt
    ? encodeURIComponent(safe.profilePhotoUpdatedAt)
    : '1';
  return {
    ...safe,
    role: canonicalRole,
    legacyRole:
      safe.legacyRole !== undefined
        ? safe.legacyRole
        : safe.role !== canonicalRole
          ? safe.role
          : null,
    permissions: normalizePermissions(safe.permissions, canonicalRole),
    dateOfBirth: safe.dateOfBirth ?? null,
    gender: safe.gender ?? '',
    address: safe.address ?? '',
    areaLocation: safe.areaLocation ?? '',
    emergencyContactName: safe.emergencyContactName ?? '',
    emergencyContactPhone: safe.emergencyContactPhone ?? '',
    profilePhotoUrl: profilePhotoPath ? `/api/auth/profile/photo?v=${photoVersion}` : null,
    profilePhotoUpdatedAt: safe.profilePhotoUpdatedAt ?? null,
    mustChangePassword: Boolean(safe.mustChangePassword),
    emailVerifiedAt: safe.emailVerifiedAt ?? null,
    permissionVersion: safe.permissionVersion ?? 1,
  };
}

export function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim();
  }
  return req.ip || req.socket.remoteAddress || '127.0.0.1';
}

export function buildAuditLog(params: {
  user: Pick<UserRecord, 'id' | 'name' | 'role'> | null;
  action: string;
  module: string;
  recordType: string;
  recordId: string;
  description: string;
  previousValues?: Record<string, unknown> | null;
  newValues?: Record<string, unknown> | null;
  success: boolean;
  reason?: string;
  ipAddress: string;
  existingCount?: number;
}): AuditLog {
  const seq = (params.existingCount ?? 0) + 1;
  return {
    id: `aud-${crypto.randomUUID()}`,
    auditCode: `AUD-${String(seq).padStart(5, '0')}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
    timestamp: new Date().toISOString(),
    userId: params.user?.id ?? null,
    userName: params.user?.name ?? 'Anonymous',
    userRole: params.user?.role ?? 'UNAUTHENTICATED',
    action: params.action,
    module: params.module,
    recordType: params.recordType,
    recordId: params.recordId,
    description: params.description,
    previousValues: params.previousValues ?? null,
    newValues: params.newValues ?? null,
    success: params.success,
    reason: params.reason ?? '',
    ipAddress: params.ipAddress,
  };
}

export async function resolveRequestSession(req: Request): Promise<{
  user: UserRecord;
  tokenHash: string;
  authSource: 'cookie' | 'bearer';
  hadCookie: boolean;
} | null> {
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME]?.trim();
  const header = req.headers.authorization;
  const bearerToken =
    header && header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';

  const rawToken = cookieToken || bearerToken;
  if (!rawToken) return null;

  const tokenHash = hashSessionToken(rawToken);
  const repo = getRepository();
  const active = await repo.findActiveSessionByTokenHash(tokenHash);
  if (!active) return null;

  return {
    user: sanitizeUser(active.user),
    tokenHash,
    authSource: cookieToken ? 'cookie' : 'bearer',
    hadCookie: Boolean(cookieToken),
  };
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME]?.trim();
  const header = req.headers.authorization;
  const bearerToken =
    header && header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';

  const rawToken = cookieToken || bearerToken;
  if (!rawToken) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }

  try {
    const resolved = await resolveRequestSession(req);
    if (!resolved) {
      if (cookieToken) {
        clearSessionCookies(req, res);
      }
      res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
      return;
    }
    req.authUser = resolved.user;
    req.authTokenHash = resolved.tokenHash;
    req.authSource = resolved.authSource;
    res.setHeader('X-Permission-Version', String(resolved.user.permissionVersion ?? 1));

    const cleanPath = (req.originalUrl || req.url || '').split('?')[0];
    if (resolved.user.mustChangePassword && !MUST_CHANGE_PASSWORD_ALLOWED_PATHS.has(cleanPath)) {
      res.status(403).json({
        error: 'You must change your temporary password before accessing the ERP.',
        code: 'MUST_CHANGE_PASSWORD',
      });
      return;
    }

    next();
  } catch (err) {
    if (isDatabaseUnavailableError(err)) {
      res.status(503).json({ error: SERVICE_UNAVAILABLE_MESSAGE });
      return;
    }
    console.error('Auth verification error:', err);
    res.status(500).json({ error: 'Unable to verify session.' });
  }
}

export function requirePermission(permission: PermissionKey, moduleName: string) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    const user = req.authUser;
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!hasPermission(user, permission)) {
      const repo = getRepository();
      await repo.appendAuditLog(
        buildAuditLog({
          user,
          action: 'ACCESS_DENIED',
          module: moduleName,
          recordType: 'Permission',
          recordId: permission,
          description: `Unauthorized access attempt by ${user.name} (${user.role}) for ${permission} on ${req.method} ${req.originalUrl}.`,
          success: false,
          reason: `Missing permission: ${permission}`,
          ipAddress: getClientIp(req),
        }),
      );
      res.status(403).json({
        error: `Access denied: your role (${user.role}) does not have permission "${permission}".`,
      });
      return;
    }
    next();
  };
}

export function requireAnyPermission(permissions: readonly PermissionKey[], moduleName: string) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    const user = req.authUser;
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!hasAnyPermission(user, permissions)) {
      const repo = getRepository();
      await repo.appendAuditLog(
        buildAuditLog({
          user,
          action: 'ACCESS_DENIED',
          module: moduleName,
          recordType: 'Permission',
          recordId: permissions.join('|'),
          description: `Unauthorized access attempt by ${user.name} (${user.role}) requiring [${permissions.join(', ')}] on ${req.method} ${req.originalUrl}.`,
          success: false,
          reason: `Missing permissions: ${permissions.join(', ')}`,
          ipAddress: getClientIp(req),
        }),
      );
      res.status(403).json({
        error: `Access denied: your role (${user.role}) does not have required permissions.`,
      });
      return;
    }
    next();
  };
}

export function requireSuperAdmin(moduleName: string) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    const user = req.authUser;
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!isSuperAdmin(user)) {
      const repo = getRepository();
      await repo.appendAuditLog(
        buildAuditLog({
          user,
          action: 'ACCESS_DENIED',
          module: moduleName,
          recordType: 'Role',
          recordId: 'SUPER_ADMIN',
          description: `Blocked non-Super Admin access attempt by ${user.name} (${user.role}) on ${req.method} ${req.originalUrl}.`,
          success: false,
          reason: 'Super Admin (Clinic Owner) role required.',
          ipAddress: getClientIp(req),
        }),
      );
      res.status(403).json({
        error: 'Forbidden: Only Super Admin (Clinic Owner) may perform this operation.',
      });
      return;
    }
    next();
  };
}

export function requirePrimarySuperAdmin(moduleName: string) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    const user = req.authUser;
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!isPrimarySuperAdmin(user)) {
      const repo = getRepository();
      await repo.appendAuditLog(
        buildAuditLog({
          user,
          action: 'ACCESS_DENIED',
          module: moduleName,
          recordType: 'Role',
          recordId: 'PRIMARY_SUPER_ADMIN',
          description: `Blocked non-Primary Super Admin access attempt by ${user.name} (${user.role}) on ${req.method} ${req.originalUrl}.`,
          success: false,
          reason: 'Primary Super Admin (Clinic Owner) authority required.',
          ipAddress: getClientIp(req),
        }),
      );
      res.status(403).json({
        error: 'Forbidden: Only the Primary Super Admin (Clinic Owner) may perform this operation.',
      });
      return;
    }
    next();
  };
}
