import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import {
  Activity,
  BarChart3,
  Building2,
  CalendarClock,
  ChevronDown,
  ClipboardList,
  Cpu,
  CreditCard,
  DoorOpen,
  Eye,
  EyeOff,
  FileText,
  FolderCog,
  HeartPulse,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Receipt,
  Settings,
  ShieldCheck,
  Stethoscope,
  UserCircle2,
  UserCog,
  Users,
  UsersRound,
  Wallet,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { isNavHrefActive } from '../lib/clinicUi.ts';
import { ClinicLogo } from './ClinicLogo.tsx';
import { UserAvatar } from './UserAvatar.tsx';
import { ROLE_LABELS, toCanonicalRole } from '../shared/rbac.ts';
import type { PermissionKey } from '../shared/types.ts';

interface NavItem {
  to: string;
  label: string;
  permission?: PermissionKey;
  anyPermissions?: PermissionKey[];
  superAdminOnly?: boolean;
  icon: typeof LayoutDashboard;
}

const NAV_GROUPS: Array<{ heading: string; items: NavItem[] }> = [
  {
    heading: 'Overview',
    items: [
      { to: '/', label: 'Dashboard', permission: 'dashboard.view', icon: LayoutDashboard },
      { to: '/patients', label: 'Patients & 360°', permission: 'patients.view', icon: Users },
    ],
  },
  {
    heading: 'Clinical Services',
    items: [
      { to: '/eecp', label: 'EECP Therapy', permission: 'eecp.view', icon: Activity },
      { to: '/detox', label: 'Detox Medicine', permission: 'detox.view', icon: HeartPulse },
      { to: '/diet-cards', label: 'Diet Card', permission: 'diet.view', icon: ClipboardList },
    ],
  },
  {
    heading: 'Appointments',
    items: [
      { to: '/appointments', label: 'All Appointments', permission: 'appointments.view', icon: CalendarClock },
      { to: '/appointments?type=EECP+Session', label: 'EECP Scheduling', permission: 'appointments.view', icon: CalendarClock },
      { to: '/appointments?type=Detox+Session', label: 'Detox Scheduling', permission: 'appointments.view', icon: CalendarClock },
      { to: '/appointments?type=Doctor+Consultation', label: 'Doctor Consultations', permission: 'appointments.view', icon: Stethoscope },
      { to: '/appointments?type=Diet+Card+Follow-up', label: 'Diet Follow-ups', permission: 'appointments.view', icon: ClipboardList },
    ],
  },
  {
    heading: 'Doctors & Resources',
    items: [
      { to: '/doctors', label: 'Doctors Directory', permission: 'doctors.view', icon: Stethoscope },
      {
        to: '/doctors/fees',
        label: 'Consultation Fees',
        permission: 'doctors.fees.manage',
        superAdminOnly: true,
        icon: Wallet,
      },
      {
        to: '/eecp/machines',
        label: 'EECP Machines',
        permission: 'eecp.manage_machines',
        superAdminOnly: true,
        icon: Cpu,
      },
      { to: '/cabins', label: 'Cabins & Suites', permission: 'cabins.view', icon: DoorOpen },
      {
        to: '/expense-categories',
        label: 'Expense Categories',
        permission: 'expenses.categories.manage',
        superAdminOnly: true,
        icon: FolderCog,
      },
    ],
  },
  {
    heading: 'CRM & Finance',
    items: [
      { to: '/seminars', label: 'Seminars & Leads', permission: 'seminars.view', icon: UsersRound },
      { to: '/payments', label: 'Payments & Receipts', permission: 'payments.view', icon: CreditCard },
      { to: '/providers', label: 'Bank & MFS Providers', permission: 'providers.view', icon: Building2 },
      { to: '/expenses', label: 'Expenses & Vouchers', permission: 'expenses.view', icon: Receipt },
      { to: '/reports', label: 'Financial Reports', permission: 'reports.view', icon: BarChart3 },
    ],
  },
  {
    heading: 'Governance & System',
    items: [
      { to: '/staff', label: 'Staff Directory', permission: 'staff.view', icon: UserCog },
      { to: '/admin', label: 'Users & Permissions', permission: 'users.view', icon: ShieldCheck },
      { to: '/audit-logs', label: 'Audit Logs', permission: 'audit.view', icon: FileText },
      {
        to: '/settings',
        label: 'Settings & Backup',
        anyPermissions: ['settings.manage', 'backup.manage'],
        icon: Settings,
      },
    ],
  },
];

const ROUTE_TITLES: Record<string, string> = {
  '/': 'Clinic Operations Dashboard',
  '/seminars': 'Seminar & Lead CRM',
  '/patients': 'Patient Management',
  '/eecp': 'EECP Therapy Management (36-Session Protocol)',
  '/eecp/machines': 'EECP Machines & Suite Management',
  '/detox': 'Detox Medicine Program (20–25 Sessions)',
  '/diet-cards': 'Patient Diet Cards & Daily Progress',
  '/appointments': 'Clinic Appointments & Resource Scheduling',
  '/doctors': 'Doctors Directory & Schedules',
  '/doctors/fees': 'Doctor Consultation & Renewal Fees',
  '/cabins': 'Clinic Cabins & Therapy Suites',
  '/expense-categories': 'Dynamic Expense Categories',
  '/payments': 'Payments, Installments & Refunds',
  '/providers': 'Dynamic Bank & MFS Providers',
  '/expenses': 'Expense & Voucher Management',
  '/staff': 'Staff Directory & Payroll',
  '/admin': 'Users, Roles & Granular Permissions',
  '/audit-logs': 'Append-Only Audit Logs',
  '/reports': 'Operational Cash-Basis Reports',
  '/settings': 'Clinic Settings & Database Backup',
  '/my-profile': 'My Profile & Account',
};

export function AppShell({ children }: { children: ReactNode }) {
  const { user, isSuperAdmin, storageStatus, changePassword, logout, can, canAny } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [showPwModal, setShowPwModal] = useState(false);
  const [pwForm, setPwForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [showPw, setShowPw] = useState({ current: false, next: false, confirm: false });
  const [pwError, setPwError] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const profileMenuRef = useRef<HTMLDivElement | null>(null);
  const location = useLocation();

  useEffect(() => {
    setProfileMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!profileMenuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (profileMenuRef.current && !profileMenuRef.current.contains(event.target as Node)) {
        setProfileMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setProfileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [profileMenuOpen]);

  const handlePasswordChange = async (e: FormEvent) => {
    e.preventDefault();
    setPwError('');
    if (pwForm.newPassword.length < 8) {
      setPwError('New password must be at least 8 characters.');
      return;
    }
    if (pwForm.newPassword !== pwForm.confirmPassword) {
      setPwError('New password and confirmation do not match.');
      return;
    }
    setPwBusy(true);
    try {
      await changePassword(pwForm.currentPassword, pwForm.newPassword, pwForm.confirmPassword);
      setShowPwModal(false);
      setPwForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      setShowPw({ current: false, next: false, confirm: false });
    } catch (err) {
      setPwError(err instanceof Error ? err.message : 'Unable to update password.');
    } finally {
      setPwBusy(false);
    }
  };

  const currentTitle =
    location.pathname.startsWith('/patients/')
      ? 'Patient 360° Profile'
      : (ROUTE_TITLES[location.pathname] ?? 'LID Heart Center ERP');

  const navContent = (
    <div className="flex flex-col h-full bg-white border-r border-slate-200">
      <div className="h-20 px-3.5 flex items-center justify-between border-b border-slate-200 shrink-0">
        <ClinicLogo variant="sidebar" />
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          aria-label="Close navigation menu"
          className="lg:hidden p-2 rounded-lg text-slate-500 hover:bg-slate-100"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav aria-label="Primary Clinic Navigation" className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
        {NAV_GROUPS.map((group) => {
          const visibleItems = group.items.filter(
            (item) =>
              (!item.superAdminOnly || isSuperAdmin) &&
              (!item.permission || can(item.permission)) &&
              (!item.anyPermissions || canAny(item.anyPermissions)),
          );
          if (visibleItems.length === 0) return null;
          return (
            <div key={group.heading}>
              <div className="px-3 mb-1.5 text-[11px] font-semibold text-slate-400 tracking-wide">
                {group.heading}
              </div>
              <div className="space-y-0.5">
                {visibleItems.map((item) => {
                  const Icon = item.icon;
                  const active = isNavHrefActive(location.pathname, location.search, item.to);
                  return (
                    <Link
                      key={item.to}
                      to={item.to}
                      onClick={() => setMobileOpen(false)}
                      className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-red-50 text-[#DC2626]'
                          : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span className="truncate">{item.label}</span>
                    </Link>
                  );
                })}
              </div>
            </div>
          );
        })}
      </nav>

      <div className="p-3 border-t border-slate-200 bg-slate-50/70 shrink-0 space-y-2">
        <Link
          to="/my-profile"
          onClick={() => setMobileOpen(false)}
          className={`flex items-center gap-2.5 px-2.5 py-2 rounded-xl border transition-colors ${
            location.pathname === '/my-profile'
              ? 'bg-red-50 border-red-200 text-[#DC2626]'
              : 'bg-white border-slate-200 hover:bg-slate-100 text-slate-900'
          }`}
        >
          <UserAvatar
            name={user?.name ?? 'User'}
            photoUrl={user?.profilePhotoUrl}
            size="sm"
          />
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold truncate">{user?.name}</div>
            <div className="text-[11px] text-slate-500 truncate">
              {user ? ROLE_LABELS[toCanonicalRole(user.role)] : ''}
            </div>
          </div>
          <span className="text-[11px] font-semibold text-[#DC2626] shrink-0">My Profile</span>
        </Link>
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => {
              setPwError('');
              setShowPwModal(true);
            }}
            className="flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors"
            title="Change account password"
          >
            <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Password</span>
          </button>
          <button
            type="button"
            onClick={() => void logout()}
            className="flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Sign Out</span>
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 sticky top-0 h-screen no-print">
        {navContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex no-print">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative w-72 max-w-[85vw] h-full z-10">{navContent}</aside>
        </div>
      )}

      {/* Main Content Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-16 bg-white border-b border-slate-200 px-4 lg:px-6 flex items-center justify-between gap-4 sticky top-0 z-30 no-print">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 -ml-2 rounded-lg text-slate-600 hover:bg-slate-100"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <h1 className="font-display text-base lg:text-lg font-bold text-slate-900 truncate">
                {currentTitle}
              </h1>
              <div className="text-xs text-slate-500 truncate hidden sm:block">
                LID Heart Center · Nawab Sirajuddaula Road, Chattogram · Asia/Dhaka (BDT ৳)
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <div className="relative" ref={profileMenuRef}>
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={profileMenuOpen}
                aria-label="Open account menu"
                onClick={() => setProfileMenuOpen((open) => !open)}
                className="flex items-center gap-2.5 px-2 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 transition-colors"
              >
                <UserAvatar
                  name={user?.name ?? 'User'}
                  photoUrl={user?.profilePhotoUrl}
                  size="sm"
                />
                <div className="hidden md:block text-left leading-tight max-w-[180px]">
                  <div className="text-xs font-semibold text-slate-900 truncate">{user?.name}</div>
                  <div className="text-[11px] text-slate-500 truncate">
                    {user ? ROLE_LABELS[toCanonicalRole(user.role)] : ''}
                  </div>
                </div>
                <ChevronDown
                  className={`w-4 h-4 text-slate-400 transition-transform ${profileMenuOpen ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                />
              </button>

              {profileMenuOpen && (
                <div
                  role="menu"
                  aria-label="Account actions"
                  className="absolute right-0 mt-2 w-60 bg-white border border-slate-200 rounded-xl shadow-lg py-1.5 z-40"
                >
                  <div className="px-3.5 py-2.5 border-b border-slate-100">
                    <div className="text-xs font-bold text-slate-900 truncate">{user?.name}</div>
                    <div className="text-[11px] text-slate-500 truncate">{user?.email}</div>
                    <div className="mt-1 inline-block text-[10px] font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                      {user ? ROLE_LABELS[toCanonicalRole(user.role)] : ''}
                    </div>
                  </div>
                  <Link
                    to="/my-profile"
                    role="menuitem"
                    onClick={() => setProfileMenuOpen(false)}
                    className="flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900"
                  >
                    <UserCircle2 className="w-4 h-4 text-[#DC2626]" aria-hidden="true" />
                    <span>My Profile</span>
                  </Link>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setProfileMenuOpen(false);
                      setPwError('');
                      setShowPwModal(true);
                    }}
                    className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900 text-left"
                  >
                    <KeyRound className="w-4 h-4 text-slate-500" aria-hidden="true" />
                    <span>Change Password</span>
                  </button>
                  <div className="my-1 border-t border-slate-100" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setProfileMenuOpen(false);
                      void logout();
                    }}
                    className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium text-red-700 hover:bg-red-50 text-left"
                  >
                    <LogOut className="w-4 h-4" aria-hidden="true" />
                    <span>Sign Out</span>
                  </button>
                </div>
              )}
            </div>
            <ClinicLogo variant="header" />
          </div>
        </header>

        {storageStatus?.runtimeEnvironment === 'preview' &&
          storageStatus.mode === 'memory-preview' && (
            <div className="bg-slate-100 border-b border-slate-200 px-4 lg:px-6 py-2 text-xs text-slate-800 flex flex-wrap items-center justify-between gap-2 no-print">
              <span>
                <strong>Environment: PREVIEW</strong> · <strong>Storage: Temporary Preview Memory</strong> — Preview data resets after server restart. No PostgreSQL credentials are required.
              </span>
            </div>
          )}

        {storageStatus?.runtimeEnvironment === 'development' &&
          storageStatus.mode === 'memory-preview' && (
            <div className="bg-amber-50 border-b border-amber-200 px-4 lg:px-6 py-2 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2 no-print">
              <span>
                <strong>Environment: DEVELOPMENT</strong> · <strong>Storage: Local Development Storage</strong> — Temporary in-memory storage is active and resets on restart.
              </span>
              {can('settings.manage') && (
                <NavLink to="/settings" className="font-semibold underline hover:text-amber-950 whitespace-nowrap">
                  View Database Setup
                </NavLink>
              )}
            </div>
          )}

        {storageStatus?.runtimeEnvironment === 'production' &&
          storageStatus.mode === 'postgresql' &&
          !storageStatus.postgresConnected && (
            <div className="bg-red-50 border-b border-red-200 px-4 lg:px-6 py-2 text-xs text-red-900 no-print">
              <strong>Environment: PRODUCTION</strong> — Production database unavailable. Contact your system administrator.
            </div>
          )}

        <main className="flex-1 p-4 lg:p-6 max-w-[1440px] w-full mx-auto">{children}</main>
      </div>

      {showPwModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 no-print">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-xl p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">Change Account Password</h3>
              <button
                type="button"
                aria-label="Close password modal"
                onClick={() => {
                  setShowPwModal(false);
                  setShowPw({ current: false, next: false, confirm: false });
                }}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-slate-600">
              Updating your password revokes all active sessions for security and signs you back in cleanly.
            </p>
            <form onSubmit={handlePasswordChange} className="space-y-3">
              {pwError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg">
                  {pwError}
                </div>
              )}
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Current Password</label>
                <div className="relative">
                  <input
                    type={showPw.current ? 'text' : 'password'}
                    required
                    value={pwForm.currentPassword}
                    onChange={(e) => setPwForm((f) => ({ ...f, currentPassword: e.target.value }))}
                    className="w-full pl-3 pr-10 py-2 border border-slate-300 rounded-lg"
                  />
                  <button
                    type="button"
                    aria-label={showPw.current ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPw((s) => ({ ...s, current: !s.current }))}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 focus:outline-none focus:text-slate-700"
                  >
                    {showPw.current ? (
                      <EyeOff className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <Eye className="w-4 h-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">New Password (min 8 chars)</label>
                <div className="relative">
                  <input
                    type={showPw.next ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={pwForm.newPassword}
                    onChange={(e) => setPwForm((f) => ({ ...f, newPassword: e.target.value }))}
                    className="w-full pl-3 pr-10 py-2 border border-slate-300 rounded-lg"
                  />
                  <button
                    type="button"
                    aria-label={showPw.next ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPw((s) => ({ ...s, next: !s.next }))}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 focus:outline-none focus:text-slate-700"
                  >
                    {showPw.next ? (
                      <EyeOff className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <Eye className="w-4 h-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Confirm New Password</label>
                <div className="relative">
                  <input
                    type={showPw.confirm ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={pwForm.confirmPassword}
                    onChange={(e) => setPwForm((f) => ({ ...f, confirmPassword: e.target.value }))}
                    className="w-full pl-3 pr-10 py-2 border border-slate-300 rounded-lg"
                  />
                  <button
                    type="button"
                    aria-label={showPw.confirm ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPw((s) => ({ ...s, confirm: !s.confirm }))}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 focus:outline-none focus:text-slate-700"
                  >
                    {showPw.confirm ? (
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
                    setShowPwModal(false);
                    setShowPw({ current: false, next: false, confirm: false });
                  }}
                  className="px-4 py-2 border border-slate-300 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={pwBusy}
                  className="px-4 py-2 bg-[#DC2626] text-white rounded-lg font-semibold disabled:opacity-60"
                >
                  {pwBusy ? 'Updating...' : 'Update Password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
