import { useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Download, Printer } from 'lucide-react';
import { apiFetch, downloadCsv } from '../lib/api.ts';
import { OFFICIAL_CLINIC_LOGO_URL } from '../components/ClinicLogo.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { SERVICE_TYPE_LABELS, getServiceBadgeClasses } from '../lib/clinicUi.ts';
import { getDhakaDateIso } from '../shared/date.ts';
import { formatBdt } from '../shared/money.ts';
import type { AppointmentServiceType } from '../shared/types.ts';

interface ServiceBreakdownRow {
  serviceType: AppointmentServiceType;
  count: number;
  billedPaisa: number;
  verifiedCollectionsPaisa: number;
  verifiedRefundsPaisa: number;
  outstandingDuesPaisa: number;
}

interface ReportPayload {
  accountingBasis: string;
  clinicName: string;
  clinicAddress: string;
  period: { fromDate: string; toDate: string };
  financialKpis: {
    packageRevenuePaisa: number;
    verifiedCollectionsPaisa: number;
    pendingVerificationPaisa: number;
    rejectedPaymentsPaisa: number;
    verifiedRefundsPaisa: number;
    remainingPatientDuesPaisa: number;
    approvedExpensesPaisa: number;
    netOperatingCashPaisa: number;
  };
  serviceBreakdown?: ServiceBreakdownRow[];
  consultationMetrics?: {
    totalConsultations: number;
    freeFirstMonthCount: number;
    renewalPaidCount: number;
    waivedCount: number;
    totalConsultationFeeBilledPaisa: number;
    totalConsultationCollectedPaisa: number;
  };
  operationalKpis: {
    newPatients: number;
    activePatients: number;
    completedTreatments: number;
    completedSessions: number;
    completedDetoxSessions?: number;
    activeDietCards?: number;
    consultationAppointments?: number;
    seminarRegistrations: number;
    seminarConversions: number;
  };
  charts: {
    incomeVsExpense: Array<{ date: string; collectionsBdt: number; expensesBdt: number }>;
    expenseCategories: Array<{ name: string; amountBdt: number }>;
    collectionsByMethod: Array<{ method: string; amountBdt: number }>;
  };
}

export function ReportsPage() {
  const { can } = useAuth();
  const today = getDhakaDateIso();
  const [fromDate, setFromDate] = useState(`${today.slice(0, 7)}-01`);
  const [toDate, setToDate] = useState(today);
  const [data, setData] = useState<ReportPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = async (from = fromDate, to = toDate) => {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<ReportPayload>(
        `/api/reports?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      );
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate report.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleMonthQuick = (monthsAgo: number) => {
    const [baseYear, baseMonth] = getDhakaDateIso().split('-').map(Number);
    const totalMonths = baseYear * 12 + (baseMonth - 1) - monthsAgo;
    const year = Math.floor(totalMonths / 12);
    const monthIndex = totalMonths % 12;
    const monthStr = String(monthIndex + 1).padStart(2, '0');
    const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
    const start = `${year}-${monthStr}-01`;
    const end = `${year}-${monthStr}-${String(lastDay).padStart(2, '0')}`;
    setFromDate(start);
    setToDate(end);
    void load(start, end);
  };

  const handleExportCsv = () => {
    if (!data) return;
    const f = data.financialKpis;
    const o = data.operationalKpis;
    const serviceRows = (data.serviceBreakdown ?? []).map((row) => [
      `Service Collections — ${SERVICE_TYPE_LABELS[row.serviceType]}`,
      (row.verifiedCollectionsPaisa / 100).toFixed(2),
      `Billed ৳${(row.billedPaisa / 100).toFixed(2)} | Due ৳${(row.outstandingDuesPaisa / 100).toFixed(2)}`,
    ]);
    downloadCsv(
      `lid-report-${data.period.fromDate}-to-${data.period.toDate}.csv`,
      ['Metric', 'Value', 'Basis'],
      [
        ['Package Contract Value (Sales)', (f.packageRevenuePaisa / 100).toFixed(2), data.accountingBasis],
        ['Verified Collections', (f.verifiedCollectionsPaisa / 100).toFixed(2), 'Cash & Verified Digital'],
        ['Pending Verification Collections', (f.pendingVerificationPaisa / 100).toFixed(2), 'Excluded from Cash Result'],
        ['Rejected Payments', (f.rejectedPaymentsPaisa / 100).toFixed(2), 'Excluded from Cash Result'],
        ['Verified Refunds', (f.verifiedRefundsPaisa / 100).toFixed(2), 'Deducted from Collections'],
        ['Remaining Patient Dues (Receivable)', (f.remainingPatientDuesPaisa / 100).toFixed(2), 'As of Report Date'],
        ['Approved Expenses', (f.approvedExpensesPaisa / 100).toFixed(2), 'Approved Vouchers'],
        ['Net Operating Cash Result', (f.netOperatingCashPaisa / 100).toFixed(2), 'Collections - Refunds - Approved Expenses'],
        ['New Patients', o.newPatients, 'In Period'],
        ['Completed EECP Packages', o.completedTreatments, 'In Period'],
        ['Completed EECP Sessions', o.completedSessions, 'In Period'],
        ['Completed Detox Sessions', o.completedDetoxSessions ?? 0, 'In Period'],
        ['Active Diet Cards', o.activeDietCards ?? 0, 'Active'],
        ['Doctor Consultations', o.consultationAppointments ?? 0, 'In Period'],
        ['Seminar Registrations', o.seminarRegistrations, 'In Period'],
        ['Seminar Conversions', o.seminarConversions, 'In Period'],
        ...serviceRows,
      ],
    );
  };

  if (loading && !data) {
    return <div className="p-8 text-sm text-slate-500">Generating operational cash-basis statement...</div>;
  }

  if (!data) {
    return <div className="p-6 text-sm text-red-700">{error || 'Report unavailable.'}</div>;
  }

  const f = data.financialKpis;
  const o = data.operationalKpis;
  const serviceBreakdown = data.serviceBreakdown ?? [];
  const cm = data.consultationMetrics;

  return (
    <div className="space-y-6">
      {/* Date Filter Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3 no-print">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="font-semibold text-slate-600">From:</label>
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-300 rounded-lg"
          />
          <label className="font-semibold text-slate-600">To:</label>
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-300 rounded-lg"
          />
          <button
            type="button"
            onClick={() => void load()}
            className="px-3 py-1.5 bg-[#DC2626] text-white rounded-lg font-semibold"
          >
            Apply Range
          </button>
          <button
            type="button"
            onClick={() => handleMonthQuick(0)}
            className="px-2.5 py-1.5 border border-slate-300 rounded-lg hover:bg-slate-50"
          >
            This Month
          </button>
          <button
            type="button"
            onClick={() => handleMonthQuick(1)}
            className="px-2.5 py-1.5 border border-slate-300 rounded-lg hover:bg-slate-50"
          >
            Last Month
          </button>
        </div>

        <div className="flex items-center gap-2">
          {can('reports.export') && (
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 rounded-lg text-xs font-medium hover:bg-slate-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export CSV</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-900 text-white rounded-lg text-xs font-semibold"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Print Statement</span>
          </button>
        </div>
      </div>

      {/* Statement Header */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-16 h-16 p-1 rounded-lg border border-slate-200 bg-white flex items-center justify-center shrink-0">
              <img
                src={OFFICIAL_CLINIC_LOGO_URL}
                alt="LID Heart Center Official Logo"
                className="w-full h-full object-contain select-none"
              />
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-lg font-bold text-slate-900">
                {data.clinicName} — {data.accountingBasis}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {data.clinicAddress} · Single Clinic Ledger · Period: {data.period.fromDate} to{' '}
                {data.period.toDate}
              </p>
            </div>
          </div>
          <div className="text-right text-xs">
            <div className="text-slate-500">Net Operating Cash Result</div>
            <div
              className={`font-display text-2xl font-bold tabular-nums ${
                f.netOperatingCashPaisa >= 0 ? 'text-emerald-700' : 'text-[#DC2626]'
              }`}
            >
              {formatBdt(f.netOperatingCashPaisa)}
            </div>
          </div>
        </div>

        {/* Financial Figures Table & Operational Summary */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div>
            <h3 className="font-display text-xs font-bold uppercase tracking-wide text-slate-500 mb-2">
              Cash-Basis Financial Summary (BDT ৳)
            </h3>
            <table className="w-full text-xs border border-slate-200 rounded-lg overflow-hidden">
              <tbody className="divide-y divide-slate-100">
                <tr>
                  <td className="py-2.5 px-3 text-slate-600">Package &amp; Consultation Contract Value</td>
                  <td className="py-2.5 px-3 text-right font-mono font-semibold tabular-nums">
                    {formatBdt(f.packageRevenuePaisa)}
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 px-3 text-slate-900 font-semibold">Verified Collections</td>
                  <td className="py-2.5 px-3 text-right font-mono font-bold text-emerald-700 tabular-nums">
                    {formatBdt(f.verifiedCollectionsPaisa)}
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 px-3 text-slate-600">Pending Verification (Excluded from Cash)</td>
                  <td className="py-2.5 px-3 text-right font-mono text-amber-700 tabular-nums">
                    {formatBdt(f.pendingVerificationPaisa)}
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 px-3 text-slate-600">Less: Verified Refunds</td>
                  <td className="py-2.5 px-3 text-right font-mono text-[#DC2626] tabular-nums">
                    -{formatBdt(f.verifiedRefundsPaisa)}
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 px-3 text-slate-600">Less: Approved Operating Expenses</td>
                  <td className="py-2.5 px-3 text-right font-mono text-[#DC2626] tabular-nums">
                    -{formatBdt(f.approvedExpensesPaisa)}
                  </td>
                </tr>
                <tr className="bg-slate-50 font-bold">
                  <td className="py-3 px-3 text-slate-900">Net Operating Cash Result</td>
                  <td className="py-3 px-3 text-right font-mono text-sm tabular-nums">
                    {formatBdt(f.netOperatingCashPaisa)}
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 px-3 text-slate-600">Total Clinic Patient Dues (Receivable)</td>
                  <td className="py-2.5 px-3 text-right font-mono font-semibold tabular-nums">
                    {formatBdt(f.remainingPatientDuesPaisa)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div>
            <h3 className="font-display text-xs font-bold uppercase tracking-wide text-slate-500 mb-2">
              Clinical &amp; Seminar Operations Summary
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {[
                { label: 'New Patients Enrolled', value: o.newPatients },
                { label: 'Active Clinic Patients', value: o.activePatients },
                { label: 'Completed EECP Sessions', value: o.completedSessions },
                { label: 'Completed Detox Sessions', value: o.completedDetoxSessions ?? 0 },
                { label: 'Active Diet Cards', value: o.activeDietCards ?? 0 },
                { label: 'Doctor Consultations', value: o.consultationAppointments ?? 0 },
                { label: 'Completed Treatments', value: o.completedTreatments },
                { label: 'Seminar Registrations', value: o.seminarRegistrations },
                { label: 'Seminar Lead Conversions', value: o.seminarConversions },
              ].map((m) => (
                <div key={m.label} className="p-3 rounded-lg border border-slate-200 bg-slate-50/70">
                  <div className="text-[11px] text-slate-500">{m.label}</div>
                  <div className="font-display text-xl font-bold text-slate-900 mt-1 tabular-nums">
                    {m.value}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Service-Wise Revenue & Dues Breakdown */}
        {serviceBreakdown.length > 0 && (
          <div className="pt-2">
            <h3 className="font-display text-xs font-bold uppercase tracking-wide text-slate-500 mb-2">
              Service-Wise Revenue &amp; Outstanding Dues Breakdown
            </h3>
            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="py-2.5 px-3 font-semibold">Service Line</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Enrollments / Visits</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Period Billed</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Verified Collections</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Verified Refunds</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Cumulative Dues</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {serviceBreakdown.map((row) => (
                    <tr key={row.serviceType}>
                      <td className="py-2.5 px-3">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-semibold ${getServiceBadgeClasses(row.serviceType)}`}
                        >
                          {SERVICE_TYPE_LABELS[row.serviceType]}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">{row.count}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {formatBdt(row.billedPaisa)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-semibold text-emerald-700 tabular-nums">
                        {formatBdt(row.verifiedCollectionsPaisa)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono text-[#DC2626] tabular-nums">
                        {formatBdt(row.verifiedRefundsPaisa)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900 tabular-nums">
                        {formatBdt(row.outstandingDuesPaisa)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Consultation Fee Policy Summary */}
        {cm && (
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
            <h3 className="font-display text-xs font-bold uppercase tracking-wide text-slate-500 mb-2">
              Doctor Consultation Policy Summary (In Period)
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
              <div>
                <div className="text-slate-500">Total Consultations</div>
                <div className="font-mono font-bold text-slate-900 text-sm tabular-nums">
                  {cm.totalConsultations}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Free First Month</div>
                <div className="font-mono font-bold text-emerald-700 text-sm tabular-nums">
                  {cm.freeFirstMonthCount}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Renewal Fee Visits</div>
                <div className="font-mono font-bold text-slate-900 text-sm tabular-nums">
                  {cm.renewalPaidCount}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Fee Waived</div>
                <div className="font-mono font-bold text-amber-700 text-sm tabular-nums">
                  {cm.waivedCount}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Consultation Billed</div>
                <div className="font-mono font-bold text-slate-900 text-sm tabular-nums">
                  {formatBdt(cm.totalConsultationFeeBilledPaisa)}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Consultation Collected</div>
                <div className="font-mono font-bold text-emerald-700 text-sm tabular-nums">
                  {formatBdt(cm.totalConsultationCollectedPaisa)}
                </div>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Visual Breakdown Charts */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-5 no-print">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <h3 className="font-display text-sm font-bold text-slate-900 mb-3">
            Verified Collections by Channel (BDT)
          </h3>
          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.charts.collectionsByMethod}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis dataKey="method" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey="amountBdt" name="Collections (৳)" fill="#0f172a" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <h3 className="font-display text-sm font-bold text-slate-900 mb-3">
            Approved Expenses by Category (BDT)
          </h3>
          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.charts.expenseCategories} layout="vertical" margin={{ left: 8, right: 16 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
                <XAxis type="number" tick={{ fontSize: 11 }} />
                <YAxis dataKey="name" type="category" width={175} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey="amountBdt" name="Approved Expense (৳)" fill="#DC2626" radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </section>
    </div>
  );
}
