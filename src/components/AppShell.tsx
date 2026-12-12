import { useState, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import {
  Activity,
  BarChart3,
  Building2,
  CalendarClock,
  CreditCard,
  FileText,
  LayoutDashboard,
  LogOut,
  Menu,
  Receipt,
  Settings,
  ShieldCheck,
  UserCog,
  Users,
  UsersRound,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { ClinicLogo } from './ClinicLogo.tsx';
import { ROLE_LABELS } from '../shared/rbac.ts';
import type { PermissionKey } from '../shared/types.ts';

interface NavItem {
  to: string;
  label: string;
  permission?: PermissionKey;
  icon: typeof LayoutDashboard;
}

const NAV_GROUPS: Array<{ heading: string; items: NavItem[] }> = [
  {
    heading: 'Clinical & CRM',
    items: [
      { to: '/', label: 'Dashboard', permission: 'dashboard.view', icon: LayoutDashboard },
      { to: '/seminars', label: 'Seminars & Leads', permission: 'seminars.view', icon: UsersRound },
      { to: '/patients', label: 'Patients', permission: 'patients.view', icon: Users },
      { to: '/eecp', label: 'EECP Treatments', permission: 'eecp.view', icon: Activity },
      { to: '/appointments', label: 'Appointments', permission: 'appointments.view', icon: CalendarClock },
    ],
  },
  {
    heading: 'Finance & Accounts',
    items: [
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
      { to: '/admin', label: 'Admin & Hierarchy', permission: 'users.manage', icon: ShieldCheck },
      { to: '/audit-logs', label: 'Audit Logs', permission: 'audit.view', icon: FileText },
      { to: '/settings', label: 'Settings & Backup', permission: 'settings.manage', icon: Settings },
    ],
  },
];

const ROUTE_TITLES: Record<string, string> = {
  '/': 'Clinic Operations Dashboard',
  '/seminars': 'Seminar & Lead CRM',
  '/patients': 'Patient Management',
  '/eecp': 'EECP 35-Session Treatment Management',
  '/appointments': 'Appointment & Machine Scheduling',
  '/payments': 'Payments, Installments & Refunds',
  '/providers': 'Dynamic Bank & MFS Providers',
  '/expenses': 'Expense & Voucher Management',
  '/staff': 'Staff Directory & Payroll',
  '/admin': 'Administration & Hierarchy',
  '/audit-logs': 'Append-Only Audit Logs',
  '/reports': 'Operational Cash-Basis Reports',
  '/settings': 'Clinic Settings & Database Backup',
};

export function AppShell({ children }: { children: ReactNode }) {
  const { user, storageStatus, logout, can } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();

  const currentTitle =
    location.pathname.startsWith('/patients/')
      ? 'Patient 360° Profile'
      : (ROUTE_TITLES[location.pathname] ?? 'LID Heart Center ERP');

  const navContent = (
    <div className="flex flex-col h-full bg-white border-r border-slate-200">
      <div className="h-16 px-4 flex items-center justify-between border-b border-slate-200 shrink-0">
        <ClinicLogo />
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
            (item) => !item.permission || can(item.permission),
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
                  return (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      end={item.to === '/'}
                      onClick={() => setMobileOpen(false)}
                      className={({ isActive }) =>
                        `flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                          isActive
                            ? 'bg-red-50 text-[#DC2626]'
                            : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                        }`
                      }
                    >
                      <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span className="truncate">{item.label}</span>
                    </NavLink>
                  );
                })}
              </div>
            </div>
          );
        })}
      </nav>

      <div className="p-3 border-t border-slate-200 bg-slate-50/70 shrink-0">
        <div className="px-2 py-1.5">
          <div className="text-xs font-semibold text-slate-900 truncate">{user?.name}</div>
          <div className="text-[11px] text-slate-500 truncate">
            {user ? ROLE_LABELS[user.role] : ''}
          </div>
        </div>
        <button
          type="button"
          onClick={() => void logout()}
          className="mt-2 w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors"
        >
          <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Sign Out</span>
        </button>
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
            <div className="hidden md:flex items-center gap-2 text-xs text-slate-600">
              <span className="font-medium text-slate-900">{user?.name}</span>
              <span aria-hidden="true">·</span>
              <span>{user ? ROLE_LABELS[user.role] : ''}</span>
            </div>
          </div>
        </header>

        {storageStatus?.mode === 'memory-preview' && (
          <div className="bg-amber-50 border-b border-amber-200 px-4 lg:px-6 py-2 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2 no-print">
            <span>
              <strong>Preview Sandbox Mode:</strong> PostgreSQL is not connected in this container; data is stored in ephemeral server memory and resets on restart.
            </span>
            {can('settings.manage') && (
              <NavLink to="/settings" className="font-semibold underline hover:text-amber-950 whitespace-nowrap">
                View Database Setup
              </NavLink>
            )}
          </div>
        )}

        <main className="flex-1 p-4 lg:p-6 max-w-[1440px] w-full mx-auto">{children}</main>
      </div>
    </div>
  );
}
