import { useEffect, useState, type FormEvent } from 'react';
import { Eye, EyeOff, KeyRound, Lock, Plus, ShieldAlert, ShieldCheck, UserX, X } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import {
  ASSIGNABLE_ROLES,
  canResetUserPassword,
  isSuperAdmin as checkIsSuperAdmin,
  PERMISSION_GROUPS,
  ROLE_LABELS,
  SUPER_ADMIN_ONLY_PERMISSIONS,
  toCanonicalRole,
} from '../shared/rbac.ts';
import { evaluatePasswordStrength, validateNewPasswordPolicy } from '../shared/profileRules.ts';
import type {
  AccountStatus,
  AuditLog,
  PermissionGroup,
  PermissionKey,
  UserRecord,
  UserRole,
} from '../shared/types.ts';

interface AdminPayload {
  users: UserRecord[];
  allPermissions: PermissionKey[];
  permissionGroups?: PermissionGroup[];
  roleDefaults: Record<UserRole, PermissionKey[]>;
  recentUserActivity: AuditLog[];
}

export function AdminPage() {
  const { user: currentUser, isSuperAdmin: actorIsSuperAdmin, can } = useAuth();
  const [data, setData] = useState<AdminPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [feedback, setFeedback] = useState('');

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingUser, setEditingUser] = useState<UserRecord | null>(null);
  const [editRole, setEditRole] = useState<UserRole>('EMPLOYEE');
  const [editStatus, setEditStatus] = useState<AccountStatus>('Active');
  const [editPerms, setEditPerms] = useState<PermissionKey[]>([]);
  const [resetTarget, setResetTarget] = useState<UserRecord | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showCreatePassword, setShowCreatePassword] = useState(false);
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [showConfirmResetPassword, setShowConfirmResetPassword] = useState(false);

  const [createForm, setCreateForm] = useState({
    name: '',
    email: '',
    phone: '',
    role: 'EMPLOYEE' as UserRole,
    password: '',
  });

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<AdminPayload>('/api/admin/users');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load administration hierarchy.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleCreateUser = async (e: FormEvent) => {
    e.preventDefault();
    setModalError('');
    setFeedback('');
    try {
      const res = await apiFetch<{ user: UserRecord }>('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify(createForm),
      });
      setShowCreateModal(false);
      setShowCreatePassword(false);
      setModalError('');
      setCreateForm({ name: '', email: '', phone: '', role: 'EMPLOYEE', password: '' });
      setFeedback(`Created user ${res.user.name} (${ROLE_LABELS[toCanonicalRole(res.user.role)]}).`);
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to create user.');
    }
  };

  const openEditModal = (u: UserRecord) => {
    setModalError('');
    setEditingUser(u);
    setEditRole(toCanonicalRole(u.role));
    setEditStatus(u.status);
    setEditPerms([...u.permissions]);
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;
    setModalError('');
    setFeedback('');
    try {
      const payload: Record<string, unknown> = {};
      if (can('users.edit')) {
        payload.role = editRole;
      }
      if (can('users.deactivate')) {
        payload.status = editStatus;
      }
      if (can('users.permissions.manage')) {
        payload.permissions = editPerms;
      }
      await apiFetch(`/api/admin/users/${editingUser.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setFeedback(`Updated access permissions for ${editingUser.name}.`);
      setEditingUser(null);
      setModalError('');
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Modification blocked.');
    }
  };

  const handleDeactivate = async (u: UserRecord) => {
    setError('');
    setFeedback('');
    try {
      await apiFetch(`/api/admin/users/${u.id}`, { method: 'DELETE' });
      setFeedback(`Deactivated user ${u.name}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action blocked.');
    }
  };

  const handleResetPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    setModalError('');
    const policyError = validateNewPasswordPolicy(newPassword);
    if (policyError) {
      setModalError(policyError);
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setModalError('New password and confirmation password do not match.');
      return;
    }
    try {
      await apiFetch(`/api/admin/users/${resetTarget.id}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ newPassword, confirmPassword: confirmNewPassword }),
      });
      setFeedback(
        `Password reset completed for ${resetTarget.name}. All active sessions were revoked and they will be required to change it on next sign-in.`,
      );
      setResetTarget(null);
      setShowResetPassword(false);
      setShowConfirmResetPassword(false);
      setModalError('');
      setNewPassword('');
      setConfirmNewPassword('');
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to reset password.');
    }
  };

  const togglePerm = (perm: PermissionKey) => {
    if (!actorIsSuperAdmin && SUPER_ADMIN_ONLY_PERMISSIONS.has(perm)) return;
    setEditPerms((prev) =>
      prev.includes(perm) ? prev.filter((p) => p !== perm) : [...prev, perm],
    );
  };

  if (loading && !data) {
    return <div className="p-8 text-sm text-slate-500">Loading administration &amp; RBAC hierarchy...</div>;
  }

  const permissionGroups = data?.permissionGroups ?? PERMISSION_GROUPS;
  const editingTargetIsSuperAdmin = editingUser ? checkIsSuperAdmin(editingUser) : false;
  const editingTargetIsAdmin = editingUser ? toCanonicalRole(editingUser.role) === 'ADMIN' : false;
  const canEditModalTarget =
    editingUser &&
    (!editingTargetIsSuperAdmin || currentUser?.id === editingUser.id) &&
    (!editingTargetIsAdmin || actorIsSuperAdmin);

  return (
    <div className="space-y-6">
      {error && (
        <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-4 py-3 rounded-xl text-sm flex items-center justify-between gap-3">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} className="text-xs font-semibold underline shrink-0">Dismiss</button>
        </div>
      )}
      {feedback && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-xl text-sm flex items-center justify-between gap-3">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback('')} className="text-xs font-semibold underline shrink-0">Dismiss</button>
        </div>
      )}

      {/* Super Admin Ownership Protection Governance Banner */}
      <div className="bg-slate-900 text-white rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1 max-w-2xl">
          <div className="flex items-center gap-2 font-display text-sm font-bold">
            <ShieldAlert className="w-4 h-4 text-[#DC2626]" aria-hidden="true" />
            <span>Four-Role RBAC Hierarchy &amp; Protected Super Admin</span>
          </div>
          <p className="text-xs text-slate-300 leading-relaxed">
            Active roles: <strong>Super Admin</strong>, <strong>Admin</strong>, <strong>Manager</strong>, and <strong>Employee</strong>. Only the <strong>Super Admin (Clinic Owner)</strong> can manage Admin accounts, doctors, consultation fees, EECP machines, cabins, expense categories, and service pricing.
          </p>
        </div>
        {can('users.create') && (
          <button
            type="button"
            onClick={() => {
              setModalError('');
              setShowCreateModal(true);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg text-xs font-semibold shrink-0"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>Create ERP User</span>
          </button>
        )}
      </div>

      {/* Users & RBAC Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h2 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#DC2626]" aria-hidden="true" />
            <span>ERP User Accounts &amp; Role Hierarchy ({data?.users.length ?? 0})</span>
          </h2>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-3 px-4 font-semibold">User</th>
                <th className="py-3 px-4 font-semibold">Role</th>
                <th className="py-3 px-4 font-semibold">Permissions</th>
                <th className="py-3 px-4 font-semibold">Status</th>
                <th className="py-3 px-4 font-semibold">Last Login</th>
                <th className="py-3 px-4 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(data?.users ?? []).map((u) => {
                const targetIsOwner = checkIsSuperAdmin(u);
                const canonical = toCanonicalRole(u.role);
                return (
                  <tr key={u.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                        <span>{u.name}</span>
                        {targetIsOwner && (
                          <Lock className="w-3.5 h-3.5 text-[#DC2626]" aria-label="Protected Super Admin" />
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {u.userCode} · {u.email}
                      </div>
                    </td>
                    <td className="py-3 px-4 font-semibold text-slate-800">
                      {ROLE_LABELS[canonical]}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-600 tabular-nums">
                      {u.permissions.length} / {data?.allPermissions.length ?? 0} granted
                    </td>
                    <td className="py-3 px-4">
                      <span className={`font-semibold ${u.status === 'Active' ? 'text-emerald-700' : 'text-[#DC2626]'}`}>
                        {u.status}
                      </span>
                    </td>
                    <td className="py-3 px-4 font-mono text-[11px] text-slate-500">
                      {u.lastLogin ? u.lastLogin.replace('T', ' ').slice(0, 16) : 'Never'}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {(can('users.edit') || can('users.permissions.manage') || can('users.deactivate')) && (
                          <button
                            type="button"
                            onClick={() => openEditModal(u)}
                            className="px-2.5 py-1 border border-slate-300 rounded hover:bg-slate-50 font-medium text-slate-700"
                          >
                            Permissions &amp; Role
                          </button>
                        )}
                        {can('users.edit') && canResetUserPassword(currentUser, u) && (
                          <button
                            type="button"
                            onClick={() => {
                              setModalError('');
                              setResetTarget(u);
                              setNewPassword('');
                              setConfirmNewPassword('');
                              setShowResetPassword(false);
                              setShowConfirmResetPassword(false);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded hover:bg-slate-50 font-medium text-slate-700"
                          >
                            <KeyRound className="w-3 h-3" />
                            <span>Reset Password</span>
                          </button>
                        )}
                        {can('users.deactivate') && !targetIsOwner && (
                          <button
                            type="button"
                            onClick={() => void handleDeactivate(u)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-red-200 text-[#DC2626] rounded hover:bg-red-50 font-medium"
                          >
                            <UserX className="w-3 h-3" />
                            <span>Deactivate</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {(data?.users ?? []).length === 0 && (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-slate-500">
                    No ERP user accounts found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Recent Admin & Security Activity */}
      <section className="bg-white border border-slate-200 rounded-xl p-5">
        <h3 className="font-display text-sm font-bold text-slate-900 mb-3">
          Recent Security &amp; Administration Activity
        </h3>
        <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto text-xs">
          {(data?.recentUserActivity ?? []).slice(0, 15).map((log) => (
            <div key={log.id} className="py-2 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="font-semibold text-slate-900 truncate">
                  {log.action} · {log.userName} ({log.userRole})
                </div>
                <div className="text-slate-500 truncate">{log.description}</div>
              </div>
              <div className="text-right shrink-0">
                <div className={`font-semibold ${log.success ? 'text-emerald-700' : 'text-[#DC2626]'}`}>
                  {log.success ? 'Allowed' : 'Blocked'}
                </div>
                <div className="text-[11px] font-mono text-slate-400">{log.timestamp.slice(0, 16)}</div>
              </div>
            </div>
          ))}
          {(data?.recentUserActivity ?? []).length === 0 && (
            <div className="py-6 text-center text-slate-500">
              No recent security or administration events recorded.
            </div>
          )}
        </div>
      </section>

      {/* Create User Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-xl p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">Create ERP Account</h3>
              <button
                type="button"
                onClick={() => {
                  setModalError('');
                  setShowCreateModal(false);
                }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {modalError && (
              <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                {modalError}
              </div>
            )}
            <form onSubmit={handleCreateUser} className="space-y-3">
              <div>
                <label className="block font-semibold mb-1">Full Name *</label>
                <input type="text" required value={createForm.name} onChange={(e) => setCreateForm((f) => ({ ...f, name: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Email *</label>
                  <input type="email" required value={createForm.email} onChange={(e) => setCreateForm((f) => ({ ...f, email: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Phone *</label>
                  <input type="text" required value={createForm.phone} onChange={(e) => setCreateForm((f) => ({ ...f, phone: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">Assigned Role *</label>
                <select value={createForm.role} onChange={(e) => setCreateForm((f) => ({ ...f, role: e.target.value as UserRole }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white">
                  {ASSIGNABLE_ROLES.filter((r) => r !== 'ADMIN' || actorIsSuperAdmin).map((r) => (
                    <option key={r} value={r}>{ROLE_LABELS[r]}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Initial Password (min 8 chars) *</label>
                <div className="relative">
                  <input
                    type={showCreatePassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={createForm.password}
                    onChange={(e) => setCreateForm((f) => ({ ...f, password: e.target.value }))}
                    className="w-full pl-3 pr-10 py-2 border border-slate-300 rounded-lg"
                  />
                  <button
                    type="button"
                    aria-label={showCreatePassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowCreatePassword((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 focus:outline-none focus:text-slate-700"
                  >
                    {showCreatePassword ? (
                      <EyeOff className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <Eye className="w-4 h-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setModalError('');
                    setShowCreatePassword(false);
                    setShowCreateModal(false);
                  }}
                  className="px-4 py-2 border border-slate-300 rounded-lg"
                >
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-[#DC2626] text-white rounded-lg font-semibold">Create User</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Role & Granular Permissions Modal */}
      {editingUser && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-3xl w-full border border-slate-200 shadow-xl overflow-hidden max-h-[92vh] flex flex-col text-xs">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="font-display text-base font-bold text-slate-900">
                  Manage Role &amp; Granular Permissions — {editingUser.name}
                </h3>
                <div className="text-slate-500">
                  {editingUser.email} · {editingTargetIsSuperAdmin ? 'Protected Super Admin' : editingUser.userCode}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setModalError('');
                  setEditingUser(null);
                }}
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="p-5 overflow-y-auto space-y-4">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">Role</label>
                  <select
                    value={editRole}
                    disabled={editingTargetIsSuperAdmin || !can('users.edit') || (editingTargetIsAdmin && !actorIsSuperAdmin)}
                    onChange={(e) => {
                      const nextR = e.target.value as UserRole;
                      setEditRole(nextR);
                      if (data?.roleDefaults[nextR]) {
                        setEditPerms([...data.roleDefaults[nextR]]);
                      }
                    }}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white disabled:bg-slate-100"
                  >
                    {editingTargetIsSuperAdmin && <option value="SUPER_ADMIN">{ROLE_LABELS.SUPER_ADMIN}</option>}
                    {ASSIGNABLE_ROLES.filter((r) => r !== 'ADMIN' || actorIsSuperAdmin || editRole === 'ADMIN').map((r) => (
                      <option key={r} value={r}>{ROLE_LABELS[r]}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Account Status</label>
                  <select
                    value={editStatus}
                    disabled={editingTargetIsSuperAdmin || !can('users.deactivate')}
                    onChange={(e) => setEditStatus(e.target.value as AccountStatus)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white disabled:bg-slate-100"
                  >
                    <option value="Active">Active</option>
                    <option value="Inactive">Inactive</option>
                    <option value="Suspended">Suspended</option>
                  </select>
                </div>
              </div>

              <div>
                <div className="font-semibold text-slate-900 mb-2">
                  Granular Permissions Matrix ({editPerms.length} selected)
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 max-h-80 overflow-y-auto p-3 border border-slate-200 rounded-xl bg-slate-50">
                  {permissionGroups.map((group) => (
                    <div key={group.id} className="bg-white border border-slate-200 rounded-lg p-3 space-y-1.5">
                      <div className="font-semibold text-slate-900 text-[11px] border-b border-slate-100 pb-1">
                        {group.label}
                      </div>
                      <div className="space-y-1">
                        {group.permissions.map((perm) => {
                          const ownerOnly = Boolean(perm.superAdminOnly);
                          const disabled =
                            editingTargetIsSuperAdmin ||
                            !can('users.permissions.manage') ||
                            (ownerOnly && !actorIsSuperAdmin);
                          return (
                            <label
                              key={perm.key}
                              className={`flex items-start gap-2 text-[11px] ${
                                disabled ? 'text-slate-400 cursor-not-allowed' : 'text-slate-700 cursor-pointer'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={editPerms.includes(perm.key)}
                                disabled={disabled}
                                onChange={() => togglePerm(perm.key)}
                                className="mt-0.5"
                              />
                              <span className="leading-tight">
                                <span className="block font-medium text-slate-800">{perm.label}</span>
                                <span className="font-mono text-[10px] text-slate-400">{perm.key}</span>
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setModalError('');
                    setEditingUser(null);
                  }}
                  className="px-4 py-2 border border-slate-300 rounded-lg"
                >
                  Cancel
                </button>
                {canEditModalTarget && (
                  <button type="submit" className="px-4 py-2 bg-[#DC2626] text-white rounded-lg font-semibold">
                    Save Permissions
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Password Reset Modal */}
      {resetTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full border border-slate-200 shadow-xl p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">
                Reset Password — {resetTarget.name}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setModalError('');
                  setShowResetPassword(false);
                  setShowConfirmResetPassword(false);
                  setResetTarget(null);
                }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[11px] text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-2.5">
              All active sessions for this user will be revoked immediately. They will be required to create a new personal password after signing in with this temporary password.
            </p>
            {modalError && (
              <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                {modalError}
              </div>
            )}
            <form onSubmit={handleResetPassword} className="space-y-3">
              <div>
                <label className="block font-semibold mb-1">New Temporary Password *</label>
                <div className="relative">
                  <input
                    type={showResetPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Min 8 chars, upper, lower & number"
                    className="w-full pl-3 pr-10 py-2 border border-slate-300 rounded-lg"
                  />
                  <button
                    type="button"
                    aria-label={showResetPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowResetPassword((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 focus:outline-none focus:text-slate-700"
                  >
                    {showResetPassword ? (
                      <EyeOff className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <Eye className="w-4 h-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
                {newPassword && (
                  <div className="mt-1 text-[11px] text-slate-500">
                    Strength: <span className="font-medium text-slate-700">{evaluatePasswordStrength(newPassword).label}</span>
                  </div>
                )}
              </div>
              <div>
                <label className="block font-semibold mb-1">Confirm New Password *</label>
                <div className="relative">
                  <input
                    type={showConfirmResetPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={confirmNewPassword}
                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                    placeholder="Re-enter temporary password"
                    className="w-full pl-3 pr-10 py-2 border border-slate-300 rounded-lg"
                  />
                  <button
                    type="button"
                    aria-label={showConfirmResetPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowConfirmResetPassword((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 focus:outline-none focus:text-slate-700"
                  >
                    {showConfirmResetPassword ? (
                      <EyeOff className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <Eye className="w-4 h-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setModalError('');
                    setShowResetPassword(false);
                    setShowConfirmResetPassword(false);
                    setResetTarget(null);
                  }}
                  className="px-4 py-2 border border-slate-300 rounded-lg"
                >
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-[#DC2626] text-white rounded-lg font-semibold">Reset Password</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
