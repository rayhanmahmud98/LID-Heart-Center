import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { hashSessionToken } from '../crypto.ts';
import { getRepository } from '../store/index.ts';
import type { StoredUserRecord } from '../seed/demoData.ts';
import {
  hasAnyPermission,
  hasPermission,
  isSuperAdmin,
  normalizePermissions,
  toCanonicalRole,
} from '../../shared/rbac.ts';
import type { AuditLog, PermissionKey, UserRecord } from '../../shared/types.ts';

export interface AuthenticatedRequest extends Request {
  authUser?: UserRecord;
  authTokenHash?: string;
}

export function sanitizeUser(u: StoredUserRecord): UserRecord {
  const { passwordHash: _omitted, ...safe } = u;
  const canonicalRole = toCanonicalRole(safe.role);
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

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  const rawToken = header.slice('Bearer '.length).trim();
  if (!rawToken) {
    res.status(401).json({ error: 'Authentication token is missing.' });
    return;
  }

  try {
    const tokenHash = hashSessionToken(rawToken);
    const repo = getRepository();
    const active = await repo.findActiveSessionByTokenHash(tokenHash);
    if (!active) {
      res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
      return;
    }
    req.authUser = sanitizeUser(active.user);
    req.authTokenHash = tokenHash;
    next();
  } catch (err) {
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
