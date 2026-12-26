import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { apiFetch, setCsrfToken } from '../lib/api.ts';
import {
  hasAllPermissions,
  hasAnyPermission,
  hasPermission,
  isSuperAdmin as checkIsSuperAdmin,
  toCanonicalRole,
} from '../shared/rbac.ts';
import type { CanonicalUserRole, PermissionKey, UserRecord } from '../shared/types.ts';

export type RuntimeEnvironment = 'preview' | 'development' | 'production';

export interface StorageStatusInfo {
  mode: 'postgresql' | 'memory-preview';
  postgresConfigured: boolean;
  postgresConnected: boolean;
  runtimeEnvironment: RuntimeEnvironment;
  environmentMode: 'demo' | 'production';
  notice: string;
}

export interface BootstrapStatus {
  clinicName: string;
  address: string;
  runtimeEnvironment: RuntimeEnvironment;
  environmentMode: 'demo' | 'production';
  needsInitialClaim: boolean;
  storageStatus: StorageStatusInfo;
  serviceUnavailable?: boolean;
  error?: string;
}

interface AuthContextValue {
  user: UserRecord | null;
  role: CanonicalUserRole | null;
  isSuperAdmin: boolean;
  storageStatus: StorageStatusInfo | null;
  bootstrap: BootstrapStatus | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  setupSuperAdmin: (params: {
    email: string;
    name?: string;
    password: string;
    confirmPassword: string;
  }) => Promise<void>;
  changePassword: (
    currentPassword: string | undefined,
    newPassword: string,
    confirmPassword?: string,
  ) => Promise<void>;
  syncUser: (nextUser: UserRecord) => void;
  logout: () => Promise<void>;
  refreshBootstrap: () => Promise<void>;
  can: (permission: PermissionKey) => boolean;
  canAny: (permissions: readonly PermissionKey[]) => boolean;
  canAll: (permissions: readonly PermissionKey[]) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserRecord | null>(null);
  const [storageStatus, setStorageStatus] = useState<StorageStatusInfo | null>(null);
  const [bootstrap, setBootstrap] = useState<BootstrapStatus | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshBootstrap = useCallback(async () => {
    const res = await fetch('/api/auth/bootstrap-status', {
      credentials: 'include',
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    });
    let data: BootstrapStatus | null = null;
    try {
      data = (await res.json()) as BootstrapStatus;
    } catch {
      data = null;
    }
    if (data && data.storageStatus) {
      setBootstrap(data);
      setStorageStatus(data.storageStatus);
      return;
    }
    if (!res.ok) {
      const fallbackStatus: StorageStatusInfo = {
        mode: 'postgresql',
        postgresConfigured: true,
        postgresConnected: false,
        runtimeEnvironment: 'production',
        environmentMode: 'production',
        notice: 'Production database unavailable. Contact your system administrator.',
      };
      setBootstrap({
        clinicName: 'LID Heart Center',
        address: 'Nawab Sirajuddaula Road, Chattogram, Bangladesh',
        runtimeEnvironment: 'production',
        environmentMode: 'production',
        needsInitialClaim: false,
        storageStatus: fallbackStatus,
        serviceUnavailable: true,
        error: 'Production database unavailable. Contact your system administrator.',
      });
      setStorageStatus(fallbackStatus);
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        await refreshBootstrap();
        const sessionRes = await apiFetch<{
          authenticated: boolean;
          user: UserRecord | null;
          storageStatus: StorageStatusInfo;
          csrfToken: string | null;
        }>('/api/auth/session');
        if (active) {
          setCsrfToken(sessionRes.csrfToken ?? null);
          setUser(sessionRes.authenticated ? sessionRes.user : null);
          setStorageStatus(sessionRes.storageStatus);
        }
      } catch {
        setCsrfToken(null);
        if (active) setUser(null);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [refreshBootstrap]);

  const login = useCallback(
    async (email: string, password: string) => {
      const res = await apiFetch<{ user: UserRecord; csrfToken?: string }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      setCsrfToken(res.csrfToken ?? null);
      setUser(res.user);
      await refreshBootstrap();
    },
    [refreshBootstrap],
  );

  const setupSuperAdmin = useCallback(
    async (params: {
      email: string;
      name?: string;
      password: string;
      confirmPassword: string;
    }) => {
      const res = await apiFetch<{ user: UserRecord; csrfToken?: string }>('/api/auth/setup', {
        method: 'POST',
        body: JSON.stringify(params),
      });
      setCsrfToken(res.csrfToken ?? null);
      setUser(res.user);
      await refreshBootstrap();
    },
    [refreshBootstrap],
  );

  const changePassword = useCallback(
    async (currentPassword: string | undefined, newPassword: string, confirmPassword?: string) => {
      const payload: Record<string, string | undefined> = { currentPassword, newPassword };
      if (confirmPassword !== undefined) {
        payload.confirmPassword = confirmPassword;
      }
      await apiFetch('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      // Server revokes all active sessions and clears cookies on password change.
      setCsrfToken(null);
      setUser(null);
    },
    [],
  );

  const syncUser = useCallback((nextUser: UserRecord) => {
    setUser(nextUser);
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore logout failure (e.g. already expired)
    } finally {
      setCsrfToken(null);
      setUser(null);
    }
  }, []);

  const can = useCallback(
    (permission: PermissionKey) => {
      if (!user) return false;
      return hasPermission(user, permission);
    },
    [user],
  );

  const canAny = useCallback(
    (permissions: readonly PermissionKey[]) => {
      if (!user) return false;
      return hasAnyPermission(user, permissions);
    },
    [user],
  );

  const canAll = useCallback(
    (permissions: readonly PermissionKey[]) => {
      if (!user) return false;
      return hasAllPermissions(user, permissions);
    },
    [user],
  );

  const role = user ? toCanonicalRole(user.role) : null;
  const isSuperAdmin = checkIsSuperAdmin(user);

  return (
    <AuthContext.Provider
      value={{
        user,
        role,
        isSuperAdmin,
        storageStatus,
        bootstrap,
        loading,
        login,
        setupSuperAdmin,
        changePassword,
        syncUser,
        logout,
        refreshBootstrap,
        can,
        canAny,
        canAll,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
