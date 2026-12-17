import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  AlertTriangle,
  Calendar,
  CalendarClock,
  ClipboardCheck,
  Clock,
  CreditCard,
  RefreshCw,
  TrendingUp,
  Users,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { SERVICE_TYPE_LABELS, getServiceBadgeClasses } from '../lib/clinicUi.ts';
import { formatBdt } from '../shared/money.ts';
import type {
  Appointment,
  AppointmentServiceType,
  DietCard,
  EecpMachine,
  Expense,
  InstallmentPlan,
  Patient,
  Payment,
  SeminarRegistration,
} from '../shared/types.ts';

interface OverdueDeadlineItem {
  enrollmentId: string;
  enrollmentCode: string;
  serviceType: AppointmentServiceType;
  patientId: string;
  patientName: string;
  patientCode: string;
  deadlineDate: string;
  daysOverdue: number;
  remainingBalancePaisa: number;
}

interface DashboardPayload {
  today: string;
  access?: {
    canViewPayments: boolean;
    canViewExpenses: boolean;
    canViewSeminars: boolean;
  };
  kpis: {
    totalPatients: number;
    activePatients: number;
    treatmentCompleted: number;
    todaysAppointments: number;
    todaysEecpSessions: number;
    todaysDetoxSessions?: number;
    todaysVerifiedCollectionsPaisa: number | null;
    monthlyVerifiedCollectionsPaisa: number | null;
    monthlyPackageSalesPaisa: number | null;
    pendingDuesPaisa: number | null;
    monthlyExpensesPaisa: number | null;
    netOperatingCashPaisa: number | null;
    seminarRegistrations: number | null;
    convertedLeads: number | null;
    seminarConversionRate: number | null;
    serviceEnrollmentsByType?: {
      EECP: number;
      DETOX: number;
      DIET_CARD: number;
    };
    activeDetoxCount?: number;
    activeDietCardsCount?: number;
    consultationRevenuePaisa?: number | null;
    freeConsultationsCount?: number;
    paidConsultationsCount?: number;
  };
  widgets: {
    todaysSchedule: Appointment[];
    upcomingAppointments: Appointment[];
    recentPatients: Patient[];
    recentSeminarLeads: SeminarRegistration[];
    followUpReminders: SeminarRegistration[];
    pendingVerificationPayments: Payment[];
    overdueInstallments: Array<InstallmentPlan & { patientName: string; patientCode: string }>;
    overduePaymentDeadlines?: OverdueDeadlineItem[];
    dietCardsDueReview?: Array<DietCard & { patientName: string; patientCode: string }>;
    recentPayments: Payment[];
    recentExpenses: Expense[];
    machines: EecpMachine[];
  };
  charts: {
    revenueVsExpense: Array<{ date: string; collectionsBdt: number; expensesBdt: number }>;
    treatmentProgress: Array<{ stage: string; count: number }>;
    leadPipeline: Array<{ status: string; count: number }>;
    registrationTrend: Array<{ date: string; count: number }>;
  };
}

export function DashboardPage() {
  const { can } = useAuth();
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<DashboardPayload>('/api/dashboard');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load dashboard.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  if (loading && !data) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4">
          {Array.from({ length: 12 }).map((_, i) => (
            <div key={i} className="h-24 bg-white border border-slate-200 rounded-xl animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="bg-white border border-red-200 rounded-xl p-6 text-sm text-red-800 flex items-center justify-between gap-4">
        <span>{error || 'Dashboard data unavailable.'}</span>
        <button
          type="button"
          onClick={() => void load()}
          className="px-3 py-1.5 bg-[#DC2626] text-white rounded-lg text-xs font-semibold"
        >
          Retry
        </button>
      </div>
    );
  }

  const { kpis, widgets, charts } = data;
  const canViewPayments = data.access?.canViewPayments ?? can('payments.view');
  const canViewExpenses = data.access?.canViewExpenses ?? can('expenses.view');
  const canViewSeminars = data.access?.canViewSeminars ?? can('seminars.view');
  const overdueDeadlines = widgets.overduePaymentDeadlines ?? [];
  const dietCardsDueReview = widgets.dietCardsDueReview ?? [];

  const kpiCards: Array<{ label: string; value: string; sub: string; highlight?: boolean }> = [
    { label: 'Total Patients', value: String(kpis.totalPatients), sub: `${kpis.activePatients} Active` },
    { label: 'Active Patients', value: String(kpis.activePatients), sub: 'Ongoing Care' },
    { label: 'Treatment Completed', value: String(kpis.treatmentCompleted), sub: 'Full Protocol Completed' },
    { label: "Today's Appointments", value: String(kpis.todaysAppointments), sub: data.today },
    {
      label: "Today's Clinical Sessions",
      value: `${kpis.todaysEecpSessions} / ${kpis.todaysDetoxSessions ?? 0}`,
      sub: 'EECP / Detox Today',
    },
    ...(canViewPayments && kpis.todaysVerifiedCollectionsPaisa !== null
      ? [
          {
            label: "Today's Verified Collections",
            value: formatBdt(kpis.todaysVerifiedCollectionsPaisa),
            sub: 'Cash & Verified MFS/Bank',
          },
          {
            label: 'Monthly Collections',
            value: formatBdt(kpis.monthlyVerifiedCollectionsPaisa ?? 0),
            sub: `Pkg Sales: ${formatBdt(kpis.monthlyPackageSalesPaisa ?? 0)}`,
          },
          {
            label: 'Pending Dues',
            value: formatBdt(kpis.pendingDuesPaisa ?? 0),
            sub: 'Receivable Balance',
          },
        ]
      : []),
    ...(canViewExpenses && kpis.monthlyExpensesPaisa !== null
      ? [
          {
            label: 'Monthly Expenses',
            value: formatBdt(kpis.monthlyExpensesPaisa),
            sub: 'Approved Vouchers',
          },
        ]
      : []),
    ...(canViewPayments && canViewExpenses && kpis.netOperatingCashPaisa !== null
      ? [
          {
            label: 'Net Operating Cash Result',
            value: formatBdt(kpis.netOperatingCashPaisa),
            sub: 'Cash-Basis Result',
            highlight: true,
          },
        ]
      : []),
    {
      label: 'Active Multi-Service',
      value: `${kpis.serviceEnrollmentsByType?.EECP ?? 0} · ${kpis.activeDetoxCount ?? 0} · ${kpis.activeDietCardsCount ?? 0}`,
      sub: 'EECP · Detox · Diet Cards',
    },
    {
      label: 'Consultations (Free / Paid)',
      value: `${kpis.freeConsultationsCount ?? 0} / ${kpis.paidConsultationsCount ?? 0}`,
      sub:
        canViewPayments && kpis.consultationRevenuePaisa !== null && kpis.consultationRevenuePaisa !== undefined
          ? `Collected ${formatBdt(kpis.consultationRevenuePaisa)}`
          : '30-Day Entitlement Window',
    },
  ];

  return (
    <div className="space-y-6">
      {/* Header row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs text-slate-500">
            Live database metrics · Operating Date {data.today} (Asia/Dhaka)
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Refresh Metrics</span>
        </button>
      </div>

      {/* 12 Operational KPIs */}
      <section
        aria-label="Key Performance Indicators"
        className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-3.5"
      >
        {kpiCards.map((card) => (
          <div
            key={card.label}
            className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col justify-between"
          >
            <div className="text-xs font-medium text-slate-500 leading-snug">{card.label}</div>
            <div
              className={`mt-2 font-display text-lg lg:text-xl font-bold tabular-nums ${
                card.highlight
                  ? (kpis.netOperatingCashPaisa ?? 0) >= 0
                    ? 'text-emerald-700'
                    : 'text-[#DC2626]'
                  : 'text-slate-900'
              }`}
            >
              {card.value}
            </div>
            <div className="mt-1 text-[11px] text-slate-500 truncate">{card.sub}</div>
          </div>
        ))}
      </section>

      {/* Primary Charts */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {(canViewPayments || canViewExpenses) && charts.revenueVsExpense.length > 0 && (
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between gap-2 mb-4">
              <div>
                <h2 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
                  <TrendingUp className="w-4 h-4 text-[#DC2626]" aria-hidden="true" />
                  <span>
                    {canViewPayments && canViewExpenses
                      ? 'Verified Collections vs. Approved Expenses (Last 15 Days)'
                      : canViewPayments
                        ? 'Verified Collections (Last 15 Days)'
                        : 'Approved Expenses (Last 15 Days)'}
                  </span>
                </h2>
                <p className="text-xs text-slate-500">Operational cash-basis daily comparison in BDT</p>
              </div>
            </div>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={charts.revenueVsExpense}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#64748b' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                  <Tooltip />
                  {canViewPayments && (
                    <Bar dataKey="collectionsBdt" name="Verified Collections (৳)" fill="#0f172a" radius={[4, 4, 0, 0]} />
                  )}
                  {canViewExpenses && (
                    <Bar dataKey="expensesBdt" name="Approved Expenses (৳)" fill="#DC2626" radius={[4, 4, 0, 0]} />
                  )}
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}

        <div className={`${canViewPayments || canViewExpenses ? 'lg:col-span-5' : 'lg:col-span-12'} bg-white border border-slate-200 rounded-xl p-5`}>
          <h2 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2 mb-1">
            <Activity className="w-4 h-4 text-[#DC2626]" aria-hidden="true" />
            <span>EECP Treatment Package Progress</span>
          </h2>
          <p className="text-xs text-slate-500 mb-4">Distribution across active and completed packages</p>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={charts.treatmentProgress} layout="vertical" margin={{ left: 8, right: 12 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
                <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: '#64748b' }} />
                <YAxis dataKey="stage" type="category" width={132} tick={{ fontSize: 11, fill: '#334155' }} />
                <Tooltip />
                <Bar dataKey="count" name="Patients" fill="#DC2626" radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </section>

      {/* Seminar Pipeline & Patient Registration Trend */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {canViewSeminars && (
          <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5">
            <h2 className="font-display text-sm font-bold text-slate-900 mb-1">
              Seminar Lead Conversion Funnel
            </h2>
            <p className="text-xs text-slate-500 mb-4">
              Conversion rate {kpis.seminarConversionRate ?? 0}% ({kpis.convertedLeads ?? 0} of {kpis.seminarRegistrations ?? 0}{' '}
              leads)
            </p>
            <div className="h-52 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={charts.leadPipeline}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis dataKey="status" tick={{ fontSize: 10, fill: '#64748b' }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#64748b' }} />
                  <Tooltip />
                  <Bar dataKey="count" name="Leads" fill="#334155" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}

        <div className={`${canViewSeminars ? 'lg:col-span-6' : 'lg:col-span-12'} bg-white border border-slate-200 rounded-xl p-5`}>
          <h2 className="font-display text-sm font-bold text-slate-900 mb-1">
            Patient Registration Trend
          </h2>
          <p className="text-xs text-slate-500 mb-4">New patient intake by registration date</p>
          <div className="h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={charts.registrationTrend}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#64748b' }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#64748b' }} />
                <Tooltip />
                <Bar dataKey="count" name="New Patients" fill="#0f172a" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </section>

      {/* Operational Lists Row 1 */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Today's Schedule */}
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
              <Calendar className="w-4 h-4 text-[#DC2626]" aria-hidden="true" />
              <span>Today&apos;s Clinic Schedule ({data.today})</span>
            </h2>
            <Link to="/appointments" className="text-xs font-semibold text-[#DC2626] hover:underline">
              Open Calendar
            </Link>
          </div>
          {widgets.todaysSchedule.length === 0 ? (
            <p className="text-xs text-slate-500 py-4">No appointments scheduled for today.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {widgets.todaysSchedule.map((a) => (
                <div key={a.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 truncate">
                      {a.startTime}–{a.endTime} · {a.patientName}
                    </div>
                    <div className="text-slate-500 truncate">
                      {a.machineName || (a.cabinNumber ? `Cabin ${a.cabinNumber}` : 'Clinic Suite')} ·{' '}
                      {a.appointmentType} · {a.doctorName ?? a.staffName ?? 'Unassigned'}
                    </div>
                  </div>
                  <span className="font-medium text-slate-700 shrink-0">{a.status}</span>
                </div>
              ))}
            </div>
          )}

          <h3 className="mt-5 mb-2 font-display text-xs font-semibold text-slate-700">
            Upcoming Appointments
          </h3>
          <div className="divide-y divide-slate-100">
            {widgets.upcomingAppointments.slice(0, 4).map((a) => (
              <div key={a.id} className="py-2 flex items-center justify-between gap-2 text-xs text-slate-600">
                <span className="truncate">
                  {a.appointmentDate} {a.startTime} · <strong className="text-slate-900">{a.patientName}</strong>
                </span>
                <span className="shrink-0">
                  {a.machineName || a.appointmentType}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* EECP Machine Availability + Pending Verification */}
        <div className="lg:col-span-6 space-y-5">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-display text-sm font-bold text-slate-900">
                EECP Machine &amp; Bed Availability
              </h2>
              <Link to="/eecp" className="text-xs font-semibold text-[#DC2626] hover:underline">
                Manage Suites
              </Link>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {widgets.machines.map((m) => (
                <div key={m.id} className="p-3 rounded-lg border border-slate-200 bg-slate-50/50">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-900">{m.code}</span>
                    <span
                      className={`text-[11px] font-semibold ${
                        m.status === 'Available'
                          ? 'text-emerald-700'
                          : m.status === 'In Use'
                            ? 'text-amber-700'
                            : 'text-[#DC2626]'
                      }`}
                    >
                      {m.status}
                    </span>
                  </div>
                  <div className="text-xs text-slate-700 mt-0.5 truncate">{m.name}</div>
                  <div className="text-[11px] text-slate-500">{m.room}</div>
                </div>
              ))}
            </div>
          </div>

          {canViewPayments && (
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="flex items-center justify-between mb-3">
                <h2 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
                  <CreditCard className="w-4 h-4 text-[#DC2626]" aria-hidden="true" />
                  <span>Pending Payment Verification ({widgets.pendingVerificationPayments.length})</span>
                </h2>
                <Link to="/payments" className="text-xs font-semibold text-[#DC2626] hover:underline">
                  Verify Queue
                </Link>
              </div>
              {widgets.pendingVerificationPayments.length === 0 ? (
                <p className="text-xs text-slate-500">All payments have been verified.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {widgets.pendingVerificationPayments.map((p) => (
                    <div key={p.id} className="py-2 flex items-center justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 truncate">
                          {p.patientName} · {p.paymentMethod}
                        </div>
                        <div className="text-slate-500 font-mono truncate">TrxID: {p.externalTrxId}</div>
                      </div>
                      <div className="font-mono font-semibold text-amber-700 tabular-nums shrink-0">
                        {formatBdt(p.amountPaisa)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Multi-Service Follow-ups: 45-Day Overdue Deadlines & Diet Cards Due Review */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {canViewPayments && (
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
                <CalendarClock className="w-4 h-4 text-[#DC2626]" aria-hidden="true" />
                <span>Overdue 45-Day Payment Deadlines ({overdueDeadlines.length})</span>
              </h2>
              <Link to="/payments" className="text-xs font-semibold text-[#DC2626] hover:underline">
                Ledger
              </Link>
            </div>
            {overdueDeadlines.length === 0 ? (
              <p className="text-xs text-slate-500">No service enrollments past their 45-day payment deadline.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {overdueDeadlines.map((od) => (
                  <div key={od.enrollmentId} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <Link
                          to={`/patients/${od.patientId}`}
                          className="font-semibold text-slate-900 hover:text-[#DC2626] truncate"
                        >
                          {od.patientName}
                        </Link>
                        <span
                          className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${getServiceBadgeClasses(od.serviceType)}`}
                        >
                          {SERVICE_TYPE_LABELS[od.serviceType]}
                        </span>
                      </div>
                      <div className="text-slate-500 truncate">
                        {od.enrollmentCode} · Deadline {od.deadlineDate} ({od.daysOverdue}d overdue)
                      </div>
                    </div>
                    <div className="font-mono font-bold text-[#DC2626] tabular-nums shrink-0">
                      {formatBdt(od.remainingBalancePaisa)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
              <ClipboardCheck className="w-4 h-4 text-amber-600" aria-hidden="true" />
              <span>Diet Cards Due Review ({dietCardsDueReview.length})</span>
            </h2>
            <Link to="/diet-cards" className="text-xs font-semibold text-[#DC2626] hover:underline">
              Open Diet Cards
            </Link>
          </div>
          {dietCardsDueReview.length === 0 ? (
            <p className="text-xs text-slate-500">No active diet cards overdue for clinical review.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {dietCardsDueReview.map((dc) => (
                <div key={dc.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <Link
                      to={`/patients/${dc.patientId}`}
                      className="font-semibold text-slate-900 hover:text-[#DC2626] truncate block"
                    >
                      {dc.patientName} ({dc.patientCode})
                    </Link>
                    <div className="text-slate-500 truncate">
                      {dc.cardCode} · {dc.title}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-mono font-semibold text-amber-700">{dc.reviewDate}</div>
                    <div className="text-[11px] text-slate-500">Review Due</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Operational Lists Row 2 */}
      <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-5">
        {canViewPayments && (
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-display text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-amber-600" aria-hidden="true" />
                <span>Overdue Installments</span>
              </h2>
            </div>
            {widgets.overdueInstallments.length === 0 ? (
              <p className="text-xs text-slate-500">No overdue installments.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {widgets.overdueInstallments.map((ins) => (
                  <div key={ins.id} className="py-2 text-xs">
                    <div className="flex justify-between font-semibold text-slate-900">
                      <span className="truncate">{ins.patientName}</span>
                      <span className="font-mono tabular-nums text-[#DC2626]">
                        {formatBdt(ins.amountPaisa)}
                      </span>
                    </div>
                    <div className="text-slate-500">
                      Due {ins.dueDate} · Inst #{ins.installmentNumber}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {canViewSeminars && (
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-display text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <Clock className="w-4 h-4 text-slate-600" aria-hidden="true" />
                <span>Follow-up Reminders</span>
              </h2>
              <Link to="/seminars" className="text-xs font-semibold text-[#DC2626] hover:underline">
                CRM
              </Link>
            </div>
            {widgets.followUpReminders.length === 0 ? (
              <p className="text-xs text-slate-500">No pending lead follow-ups.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {widgets.followUpReminders.map((l) => (
                  <div key={l.id} className="py-2 text-xs">
                    <div className="font-semibold text-slate-900 truncate">{l.fullName}</div>
                    <div className="text-slate-500 truncate">
                      {l.followUpDate} · {l.leadStatus} · {l.phone}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-display text-sm font-bold text-slate-900 flex items-center gap-1.5">
              <Users className="w-4 h-4 text-slate-600" aria-hidden="true" />
              <span>Recent Patients</span>
            </h2>
            <Link to="/patients" className="text-xs font-semibold text-[#DC2626] hover:underline">
              All
            </Link>
          </div>
          <div className="divide-y divide-slate-100">
            {widgets.recentPatients.map((p) => (
              <div key={p.id} className="py-2 text-xs">
                <Link
                  to={`/patients/${p.id}`}
                  className="font-semibold text-slate-900 hover:text-[#DC2626] block truncate"
                >
                  {p.fullName}
                </Link>
                <div className="text-slate-500 truncate">
                  {p.patientCode} · {p.areaThana} · {p.status}
                </div>
              </div>
            ))}
          </div>
        </div>

        {canViewExpenses && (
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-display text-sm font-bold text-slate-900">Recent Expenses</h2>
              <Link to="/expenses" className="text-xs font-semibold text-[#DC2626] hover:underline">
                Vouchers
              </Link>
            </div>
            <div className="divide-y divide-slate-100">
              {widgets.recentExpenses.map((e) => (
                <div key={e.id} className="py-2 text-xs">
                  <div className="flex justify-between gap-2 font-semibold text-slate-900">
                    <span className="truncate">{e.category}</span>
                    <span className="font-mono tabular-nums shrink-0">{formatBdt(e.amountPaisa)}</span>
                  </div>
                  <div className="text-slate-500 truncate">
                    {e.voucherNumber} · {e.status}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
