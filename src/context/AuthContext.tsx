import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { apiFetch, getAuthToken, setAuthToken } from '../lib/api.ts';
import {
  hasAllPermissions,
  hasAnyPermission,
  hasPermission,
  isSuperAdmin as checkIsSuperAdmin,
  toCanonicalRole,
} from '../shared/rbac.ts';
import type { CanonicalUserRole, PermissionKey, UserRecord, UserRole } from '../shared/types.ts';

export interface StorageStatusInfo {
  mode: 'postgresql' | 'memory-preview';
  postgresConfigured: boolean;
  postgresConnected: boolean;
  environmentMode: 'demo' | 'production';
  notice: string;
}

export interface DemoAccountOption {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  legacyRole?: string | null;
  roleLabel: string;
}

export interface BootstrapStatus {
  clinicName: string;
  address: string;
  environmentMode: 'demo' | 'production';
  needsInitialClaim: boolean;
  storageStatus: StorageStatusInfo;
  demoAccounts: DemoAccountOption[];
}

interface AuthContextValue {
  user: UserRecord | null;
  role: CanonicalUserRole | null;
  isSuperAdmin: boolean;
  storageStatus: StorageStatusInfo | null;
  bootstrap: BootstrapStatus | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  demoLogin: (userId: string) => Promise<void>;
  claimMainAdmin: (password: string) => Promise<void>;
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
    const data = await apiFetch<BootstrapStatus>('/api/auth/bootstrap-status');
    setBootstrap(data);
    setStorageStatus(data.storageStatus);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        await refreshBootstrap();
        if (getAuthToken()) {
          const me = await apiFetch<{ user: UserRecord; storageStatus: StorageStatusInfo }>(
            '/api/auth/me',
          );
          if (active) {
            setUser(me.user);
            setStorageStatus(me.storageStatus);
          }
        }
      } catch {
        setAuthToken(null);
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
      const res = await apiFetch<{ token: string; user: UserRecord }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      setAuthToken(res.token);
      setUser(res.user);
      await refreshBootstrap();
    },
    [refreshBootstrap],
  );

  const demoLogin = useCallback(
    async (userId: string) => {
      const res = await apiFetch<{ token: string; user: UserRecord }>('/api/auth/demo-login', {
        method: 'POST',
        body: JSON.stringify({ userId }),
      });
      setAuthToken(res.token);
      setUser(res.user);
      await refreshBootstrap();
    },
    [refreshBootstrap],
  );

  const claimMainAdmin = useCallback(
    async (password: string) => {
      const res = await apiFetch<{ token: string; user: UserRecord }>(
        '/api/auth/claim-main-admin',
        {
          method: 'POST',
          body: JSON.stringify({ password }),
        },
      );
      setAuthToken(res.token);
      setUser(res.user);
      await refreshBootstrap();
    },
    [refreshBootstrap],
  );

  const logout = useCallback(async () => {
    try {
      if (getAuthToken()) {
        await apiFetch('/api/auth/logout', { method: 'POST' });
      }
    } catch {
      // Ignore logout network failure
    } finally {
      setAuthToken(null);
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
        demoLogin,
        claimMainAdmin,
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
