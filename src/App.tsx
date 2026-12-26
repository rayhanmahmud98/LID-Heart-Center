import type { ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { AppShell } from './components/AppShell.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { ForcePasswordChangePage } from './pages/ForcePasswordChangePage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { SeminarsPage } from './pages/SeminarsPage.tsx';
import { PatientsPage } from './pages/PatientsPage.tsx';
import { PatientProfilePage } from './pages/PatientProfilePage.tsx';
import { EecpPage } from './pages/EecpPage.tsx';
import { DetoxPage } from './pages/DetoxPage.tsx';
import { DietCardPage } from './pages/DietCardPage.tsx';
import { AppointmentsPage } from './pages/AppointmentsPage.tsx';
import { DoctorsPage } from './pages/DoctorsPage.tsx';
import { CabinsPage } from './pages/CabinsPage.tsx';
import { ExpenseCategoriesPage } from './pages/ExpenseCategoriesPage.tsx';
import { PaymentsPage } from './pages/PaymentsPage.tsx';
import { ProvidersPage } from './pages/ProvidersPage.tsx';
import { ExpensesPage } from './pages/ExpensesPage.tsx';
import { StaffUsersPage } from './pages/StaffUsersPage.tsx';
import { AdminPage } from './pages/AdminPage.tsx';
import { AuditLogsPage } from './pages/AuditLogsPage.tsx';
import { ReportsPage } from './pages/ReportsPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { MyProfilePage } from './pages/MyProfilePage.tsx';
import type { PermissionKey } from './shared/types.ts';

function RequirePermission({
  permission,
  anyPermissions,
  children,
}: {
  permission?: PermissionKey;
  anyPermissions?: readonly PermissionKey[];
  children: ReactNode;
}) {
  const { can, canAny } = useAuth();
  if (permission && !can(permission)) {
    return (
      <div className="bg-white border border-red-200 rounded-xl p-6 text-sm text-red-800">
        Access Restricted: Your current role does not hold permission{' '}
        <code className="font-mono bg-red-50 px-1.5 py-0.5 rounded">{permission}</code>.
      </div>
    );
  }
  if (anyPermissions && !canAny(anyPermissions)) {
    return (
      <div className="bg-white border border-red-200 rounded-xl p-6 text-sm text-red-800">
        Access Restricted: Your current role does not hold the required permissions for this module.
      </div>
    );
  }
  return <>{children}</>;
}

function RequireSuperAdmin({ children }: { children: ReactNode }) {
  const { isSuperAdmin } = useAuth();
  if (!isSuperAdmin) {
    return (
      <div className="bg-white border border-red-200 rounded-xl p-6 text-sm text-red-800">
        Access Restricted: This master catalog module is reserved exclusively for Super Admin (Clinic Owner).
      </div>
    );
  }
  return <>{children}</>;
}

function AuthenticatedRoutes() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-sm text-slate-500">
        Initializing LID Heart Center ERP...
      </div>
    );
  }

  if (!user) {
    return <LoginPage />;
  }

  if (user.mustChangePassword) {
    return <ForcePasswordChangePage />;
  }

  return (
    <AppShell>
      <Routes>
        <Route
          path="/"
          element={
            <RequirePermission permission="dashboard.view">
              <DashboardPage />
            </RequirePermission>
          }
        />
        <Route
          path="/seminars"
          element={
            <RequirePermission permission="seminars.view">
              <SeminarsPage />
            </RequirePermission>
          }
        />
        <Route
          path="/patients"
          element={
            <RequirePermission permission="patients.view">
              <PatientsPage />
            </RequirePermission>
          }
        />
        <Route
          path="/patients/:id"
          element={
            <RequirePermission permission="patients.view">
              <PatientProfilePage />
            </RequirePermission>
          }
        />
        <Route
          path="/eecp"
          element={
            <RequirePermission permission="eecp.view">
              <EecpPage />
            </RequirePermission>
          }
        />
        <Route
          path="/eecp/machines"
          element={
            <RequireSuperAdmin>
              <RequirePermission permission="eecp.manage_machines">
                <EecpPage machinesFocus />
              </RequirePermission>
            </RequireSuperAdmin>
          }
        />
        <Route
          path="/detox"
          element={
            <RequirePermission permission="detox.view">
              <DetoxPage />
            </RequirePermission>
          }
        />
        <Route
          path="/diet-cards"
          element={
            <RequirePermission permission="diet.view">
              <DietCardPage />
            </RequirePermission>
          }
        />
        <Route
          path="/appointments"
          element={
            <RequirePermission permission="appointments.view">
              <AppointmentsPage />
            </RequirePermission>
          }
        />
        <Route
          path="/doctors"
          element={
            <RequirePermission permission="doctors.view">
              <DoctorsPage defaultTab="directory" />
            </RequirePermission>
          }
        />
        <Route
          path="/doctors/fees"
          element={
            <RequireSuperAdmin>
              <RequirePermission permission="doctors.fees.manage">
                <DoctorsPage defaultTab="fees" />
              </RequirePermission>
            </RequireSuperAdmin>
          }
        />
        <Route
          path="/cabins"
          element={
            <RequirePermission permission="cabins.view">
              <CabinsPage />
            </RequirePermission>
          }
        />
        <Route
          path="/expense-categories"
          element={
            <RequireSuperAdmin>
              <RequirePermission permission="expenses.categories.manage">
                <ExpenseCategoriesPage />
              </RequirePermission>
            </RequireSuperAdmin>
          }
        />
        <Route
          path="/payments"
          element={
            <RequirePermission permission="payments.view">
              <PaymentsPage />
            </RequirePermission>
          }
        />
        <Route
          path="/providers"
          element={
            <RequirePermission permission="providers.view">
              <ProvidersPage />
            </RequirePermission>
          }
        />
        <Route
          path="/expenses"
          element={
            <RequirePermission permission="expenses.view">
              <ExpensesPage />
            </RequirePermission>
          }
        />
        <Route
          path="/staff"
          element={
            <RequirePermission permission="staff.view">
              <StaffUsersPage />
            </RequirePermission>
          }
        />
        <Route
          path="/admin"
          element={
            <RequirePermission permission="users.view">
              <AdminPage />
            </RequirePermission>
          }
        />
        <Route
          path="/audit-logs"
          element={
            <RequirePermission permission="audit.view">
              <AuditLogsPage />
            </RequirePermission>
          }
        />
        <Route
          path="/reports"
          element={
            <RequirePermission permission="reports.view">
              <ReportsPage />
            </RequirePermission>
          }
        />
        <Route
          path="/settings"
          element={
            <RequirePermission anyPermissions={['settings.manage', 'backup.manage']}>
              <SettingsPage />
            </RequirePermission>
          }
        />
        <Route path="/my-profile" element={<MyProfilePage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AppShell>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <AuthenticatedRoutes />
      </AuthProvider>
    </BrowserRouter>
  );
}
