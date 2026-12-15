import { useEffect, useState } from 'react';
import { Download, Eye, FileText, Printer, X } from 'lucide-react';
import { apiFetch, downloadCsv } from '../lib/api.ts';
import { PrintClinicLetterhead } from '../components/ClinicLogo.tsx';
import { getDhakaDateIso } from '../shared/date.ts';
import type { AuditLog } from '../shared/types.ts';

interface AuditPayload {
  logs: AuditLog[];
  modules: string[];
  actions: string[];
}

export function AuditLogsPage() {
  const [data, setData] = useState<AuditPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [query, setQuery] = useState('');
  const [moduleFilter, setModuleFilter] = useState('ALL');
  const [actionFilter, setActionFilter] = useState('ALL');
  const [resultFilter, setResultFilter] = useState('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [diffLog, setDiffLog] = useState<AuditLog | null>(null);

  const load = async (
    q = query,
    mod = moduleFilter,
    act = actionFilter,
    resF = resultFilter,
    fromD = dateFrom,
    toD = dateTo,
  ) => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (q) params.set('q', q);
      if (mod !== 'ALL') params.set('module', mod);
      if (act !== 'ALL') params.set('action', act);
      if (resF !== 'ALL') params.set('result', resF);
      if (fromD) params.set('from', fromD);
      if (toD) params.set('to', toD);
      const res = await apiFetch<AuditPayload>(`/api/audit-logs?${params.toString()}`);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load audit logs.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleExport = () => {
    if (!data) return;
    downloadCsv(
      `lid-audit-logs-${getDhakaDateIso()}.csv`,
      ['Audit Code', 'Timestamp', 'User', 'Role', 'Module', 'Action', 'Record ID', 'Result', 'Description', 'Reason', 'IP'],
      data.logs.map((l) => [
        l.auditCode,
        l.timestamp,
        l.userName,
        l.userRole,
        l.module,
        l.action,
        l.recordId,
        l.success ? 'Success' : 'Failure/Blocked',
        l.description,
        l.reason,
        l.ipAddress,
      ]),
    );
  };

  if (loading && !data) {
    return <div className="p-8 text-sm text-slate-500">Loading immutable audit ledger...</div>;
  }

  return (
    <div className="space-y-5">
      {error && (
        <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-4 py-3 rounded-xl text-sm">
          {error}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3 no-print">
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search actor, record ID, description..."
            className="px-3 py-2 text-xs border border-slate-300 rounded-lg w-64"
          />
          <select
            value={moduleFilter}
            onChange={(e) => {
              setModuleFilter(e.target.value);
              void load(query, e.target.value, actionFilter, resultFilter);
            }}
            className="px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white"
          >
            <option value="ALL">All Modules</option>
            {(data?.modules ?? []).map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
          <select
            value={actionFilter}
            onChange={(e) => {
              setActionFilter(e.target.value);
              void load(query, moduleFilter, e.target.value, resultFilter);
            }}
            className="px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white"
          >
            <option value="ALL">All Actions</option>
            {(data?.actions ?? []).map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
          <select
            value={resultFilter}
            onChange={(e) => {
              setResultFilter(e.target.value);
              void load(query, moduleFilter, actionFilter, e.target.value);
            }}
            className="px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white"
          >
            <option value="ALL">All Outcomes</option>
            <option value="SUCCESS">Success Only</option>
            <option value="FAILURE">Denied / Failures</option>
          </select>
          <input
            type="date"
            aria-label="From date"
            value={dateFrom}
            onChange={(e) => {
              setDateFrom(e.target.value);
              void load(query, moduleFilter, actionFilter, resultFilter, e.target.value, dateTo);
            }}
            className="px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white"
          />
          <input
            type="date"
            aria-label="To date"
            value={dateTo}
            onChange={(e) => {
              setDateTo(e.target.value);
              void load(query, moduleFilter, actionFilter, resultFilter, dateFrom, e.target.value);
            }}
            className="px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white"
          />
          {(dateFrom || dateTo) && (
            <button
              type="button"
              onClick={() => {
                setDateFrom('');
                setDateTo('');
                void load(query, moduleFilter, actionFilter, resultFilter, '', '');
              }}
              className="px-2.5 py-2 text-xs text-slate-600 border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              Clear Dates
            </button>
          )}
          <button
            type="button"
            onClick={() => void load()}
            className="px-3 py-2 text-xs font-medium bg-slate-100 hover:bg-slate-200 rounded-lg"
          >
            Filter
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Export CSV</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <Printer className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Print</span>
          </button>
        </div>
      </div>

      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <PrintClinicLetterhead
          className="hidden print-flex px-5 pt-5"
          documentTitle="Audit Log Ledger"
          subtitle={`${data?.logs.length ?? 0} entries`}
        />
        <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between">
          <h2 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
            <FileText className="w-4 h-4 text-[#DC2626]" aria-hidden="true" />
            <span>Append-Only Security &amp; Operations Ledger ({data?.logs.length ?? 0} entries)</span>
          </h2>
          <span className="text-[11px] text-slate-500">Immutable · Edit &amp; Delete Disabled</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2.5 px-4 font-semibold">Timestamp (UTC)</th>
                <th className="py-2.5 px-4 font-semibold">Actor</th>
                <th className="py-2.5 px-4 font-semibold">Module / Action</th>
                <th className="py-2.5 px-4 font-semibold">Description</th>
                <th className="py-2.5 px-4 font-semibold">Outcome</th>
                <th className="py-2.5 px-4 font-semibold text-right no-print">Diff</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(data?.logs ?? []).map((l) => (
                <tr key={l.id} className="hover:bg-slate-50/70">
                  <td className="py-2.5 px-4 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                    <div>{l.timestamp.replace('T', ' ').slice(0, 19)}</div>
                    <div className="text-slate-400">{l.auditCode}</div>
                  </td>
                  <td className="py-2.5 px-4">
                    <div className="font-semibold text-slate-900">{l.userName}</div>
                    <div className="text-[11px] text-slate-500">{l.userRole} · {l.ipAddress}</div>
                  </td>
                  <td className="py-2.5 px-4">
                    <div className="font-mono font-semibold text-slate-800">{l.action}</div>
                    <div className="text-[11px] text-slate-500">{l.module} · {l.recordId}</div>
                  </td>
                  <td className="py-2.5 px-4 text-slate-700 max-w-md">
                    <div>{l.description}</div>
                    {l.reason && <div className="text-[11px] text-slate-500">Reason: {l.reason}</div>}
                  </td>
                  <td className="py-2.5 px-4">
                    <span className={`font-semibold ${l.success ? 'text-emerald-700' : 'text-[#DC2626]'}`}>
                      {l.success ? 'Success' : 'Blocked'}
                    </span>
                  </td>
                  <td className="py-2.5 px-4 text-right no-print">
                    {(l.previousValues || l.newValues) && (
                      <button
                        type="button"
                        onClick={() => setDiffLog(l)}
                        className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded text-slate-700 hover:bg-slate-50"
                      >
                        <Eye className="w-3 h-3" />
                        <span>View Diff</span>
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {(data?.logs ?? []).length === 0 && (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-slate-500">
                    No audit log entries match the selected filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {diffLog && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 no-print">
          <div className="bg-white rounded-2xl max-w-2xl w-full border border-slate-200 shadow-xl p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">
                Audit Snapshot — {diffLog.auditCode} ({diffLog.action})
              </h3>
              <button type="button" onClick={() => setDiffLog(null)}><X className="w-4 h-4" /></button>
            </div>
            <p className="text-slate-600">{diffLog.description}</p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <div className="font-semibold text-slate-700 mb-1">Previous Values</div>
                <pre className="p-3 bg-slate-50 border border-slate-200 rounded-lg overflow-x-auto text-[11px] font-mono">
                  {JSON.stringify(diffLog.previousValues ?? {}, null, 2)}
                </pre>
              </div>
              <div>
                <div className="font-semibold text-slate-700 mb-1">New Values</div>
                <pre className="p-3 bg-slate-50 border border-slate-200 rounded-lg overflow-x-auto text-[11px] font-mono">
                  {JSON.stringify(diffLog.newValues ?? {}, null, 2)}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
