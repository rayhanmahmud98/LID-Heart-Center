import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Activity, Edit3, Plus, Stethoscope, X } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { getDhakaDateIso } from '../shared/date.ts';
import { formatBdt } from '../shared/money.ts';
import type {
  EecpMachine,
  EecpSession,
  EecpTreatment,
  MachineStatus,
  Patient,
  SessionStatus,
  StaffProfile,
  TreatmentStatus,
} from '../shared/types.ts';

interface EnrichedTreatment extends EecpTreatment {
  patientName: string;
  patientCode: string;
  patientPhone: string;
}

interface EecpPayload {
  treatments: EnrichedTreatment[];
  sessions: EecpSession[];
  machines: EecpMachine[];
  operators: StaffProfile[];
  doctors: StaffProfile[];
  patients: Patient[];
}

const TREATMENT_STATUSES: TreatmentStatus[] = [
  'Planned',
  'Active',
  'On Hold',
  'Completed',
  'Discontinued',
];

const SESSION_STATUSES: SessionStatus[] = [
  'Completed',
  'Scheduled',
  'In Progress',
  'Cancelled',
  'Missed',
];

export function EecpPage() {
  const { can } = useAuth();
  const [data, setData] = useState<EecpPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [selectedTreatmentId, setSelectedTreatmentId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const [showNewTreatment, setShowNewTreatment] = useState(false);
  const [showSessionModal, setShowSessionModal] = useState(false);
  const [editingSession, setEditingSession] = useState<EecpSession | null>(null);

  const today = getDhakaDateIso();

  const [trtForm, setTrtForm] = useState({
    patientId: '',
    packageFeeBdt: '70000',
    discountBdt: '0',
    startDate: today,
    expectedCompletionDate: getDhakaDateIso(45),
    assignedDoctorId: '',
  });

  const [sessionForm, setSessionForm] = useState({
    treatmentId: '',
    sessionNumber: '1',
    sessionDate: today,
    startTime: '10:00',
    endTime: '11:00',
    machineId: '',
    preBp: '130/80',
    postBp: '124/78',
    prePulse: '76',
    postPulse: '72',
    dsRatio: '1.20',
    operatorId: '',
    doctorId: '',
    status: 'Completed' as SessionStatus,
    notes: '',
    correctionReason: '',
  });

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<EecpPayload>('/api/eecp');
      setData(res);
      if (!selectedTreatmentId && res.treatments.length > 0) {
        setSelectedTreatmentId(res.treatments[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load EECP treatments.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const openRecordSession = (trt: EnrichedTreatment) => {
    const trtSessions = data?.sessions.filter((s) => s.treatmentId === trt.id) ?? [];
    const completedNums = new Set(
      trtSessions.filter((s) => s.status === 'Completed').map((s) => s.sessionNumber),
    );
    let nextNum = 1;
    while (nextNum <= 35 && completedNums.has(nextNum)) {
      nextNum++;
    }
    if (nextNum > 35) nextNum = 35;

    const availMachine =
      data?.machines.find((m) => m.status === 'Available') ?? data?.machines[0];

    setEditingSession(null);
    setModalError('');
    setSessionForm({
      treatmentId: trt.id,
      sessionNumber: String(nextNum),
      sessionDate: today,
      startTime: '10:00',
      endTime: '11:00',
      machineId: availMachine?.id ?? '',
      preBp: '130/80',
      postBp: '124/78',
      prePulse: '76',
      postPulse: '72',
      dsRatio: '1.22',
      operatorId: data?.operators[0]?.id ?? '',
      doctorId: trt.assignedDoctorId ?? data?.doctors[0]?.id ?? '',
      status: 'Completed',
      notes: '',
      correctionReason: '',
    });
    setShowSessionModal(true);
  };

  const openEditSession = (ses: EecpSession) => {
    setEditingSession(ses);
    setModalError('');
    setSessionForm({
      treatmentId: ses.treatmentId,
      sessionNumber: String(ses.sessionNumber),
      sessionDate: ses.sessionDate,
      startTime: ses.startTime,
      endTime: ses.endTime,
      machineId: ses.machineId,
      preBp: ses.preBp,
      postBp: ses.postBp,
      prePulse: ses.prePulse ? String(ses.prePulse) : '',
      postPulse: ses.postPulse ? String(ses.postPulse) : '',
      dsRatio: ses.dsRatio,
      operatorId: ses.operatorId ?? '',
      doctorId: ses.doctorId ?? '',
      status: ses.status,
      notes: ses.notes,
      correctionReason: '',
    });
    setShowSessionModal(true);
  };

  const handleCreateTreatment = async (e: FormEvent) => {
    e.preventDefault();
    setModalError('');
    try {
      const res = await apiFetch<{ treatment: EecpTreatment }>('/api/eecp/treatments', {
        method: 'POST',
        body: JSON.stringify({
          patientId: trtForm.patientId,
          packageFeeBdt: Number(trtForm.packageFeeBdt),
          discountBdt: Number(trtForm.discountBdt),
          startDate: trtForm.startDate,
          expectedCompletionDate: trtForm.expectedCompletionDate,
          assignedDoctorId: trtForm.assignedDoctorId || null,
        }),
      });
      setShowNewTreatment(false);
      setFeedback(`Created 35-session package ${res.treatment.treatmentCode}.`);
      setSelectedTreatmentId(res.treatment.id);
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to create treatment package.');
    }
  };

  const handleTreatmentStatus = async (trtId: string, status: TreatmentStatus) => {
    setError('');
    setFeedback('');
    try {
      await apiFetch(`/api/eecp/treatments/${trtId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setFeedback(`Updated treatment status to ${status}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update treatment status.');
    }
  };

  const handleSaveSession = async (e: FormEvent) => {
    e.preventDefault();
    setModalError('');
    setFeedback('');
    try {
      const payload = {
        treatmentId: sessionForm.treatmentId,
        sessionNumber: Number(sessionForm.sessionNumber),
        sessionDate: sessionForm.sessionDate,
        startTime: sessionForm.startTime,
        endTime: sessionForm.endTime,
        machineId: sessionForm.machineId,
        preBp: sessionForm.preBp,
        postBp: sessionForm.postBp,
        prePulse: sessionForm.prePulse ? Number(sessionForm.prePulse) : null,
        postPulse: sessionForm.postPulse ? Number(sessionForm.postPulse) : null,
        dsRatio: sessionForm.dsRatio,
        operatorId: sessionForm.operatorId || null,
        doctorId: sessionForm.doctorId || null,
        status: sessionForm.status,
        notes: sessionForm.notes,
        correctionReason: sessionForm.correctionReason || undefined,
      };

      if (editingSession) {
        await apiFetch(`/api/eecp/sessions/${editingSession.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setFeedback(`Updated EECP Session #${sessionForm.sessionNumber}.`);
      } else {
        await apiFetch('/api/eecp/sessions', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setFeedback(`Recorded EECP Session #${sessionForm.sessionNumber} (${sessionForm.status}).`);
      }
      setShowSessionModal(false);
      setEditingSession(null);
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to save EECP session.');
    }
  };

  const handleMachineStatus = async (machineId: string, status: MachineStatus) => {
    setError('');
    try {
      await apiFetch(`/api/eecp/machines/${machineId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setFeedback(`Updated machine status to ${status}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update machine status.');
    }
  };

  if (loading && !data) {
    return <div className="p-8 text-sm text-slate-500">Loading EECP treatment suites...</div>;
  }

  const treatments = (data?.treatments ?? []).filter((t) => {
    if (statusFilter !== 'ALL' && t.status !== statusFilter) return false;
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      t.treatmentCode.toLowerCase().includes(q) ||
      t.patientName.toLowerCase().includes(q) ||
      t.patientCode.toLowerCase().includes(q)
    );
  });

  const activeTreatment =
    data?.treatments.find((t) => t.id === selectedTreatmentId) ?? treatments[0] ?? null;

  const activeSessions = activeTreatment
    ? (data?.sessions ?? [])
        .filter((s) => s.treatmentId === activeTreatment.id)
        .sort((a, b) => a.sessionNumber - b.sessionNumber)
    : [];

  return (
    <div className="space-y-6">
      {error && (
        <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-4 py-3 rounded-xl text-sm flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} className="text-xs font-semibold underline">
            Dismiss
          </button>
        </div>
      )}
      {feedback && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-xl text-sm flex items-center justify-between">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback('')} className="text-xs font-semibold underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Machine Suites Bar */}
      <section className="bg-white border border-slate-200 rounded-xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
          <div>
            <h2 className="font-display text-sm font-bold text-slate-900">
              EECP Machine &amp; Bed Suites (4 Units)
            </h2>
            <p className="text-xs text-slate-500">
              Standard therapy protocol: 35 non-invasive sessions (1 hour per session)
            </p>
          </div>
          {can('eecp.manage') && (
            <button
              type="button"
              onClick={() => {
                setModalError('');
                setTrtForm((f) => ({
                  ...f,
                  patientId: data?.patients[0]?.id ?? '',
                  assignedDoctorId: data?.doctors[0]?.id ?? '',
                }));
                setShowNewTreatment(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg text-xs font-semibold"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>New 35-Session Package</span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          {(data?.machines ?? []).map((m) => (
            <div key={m.id} className="p-3 rounded-lg border border-slate-200 bg-slate-50/70 flex flex-col justify-between gap-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-bold text-slate-900">{m.code} · {m.name}</div>
                  <div className="text-[11px] text-slate-500">{m.room}</div>
                </div>
                <span
                  className={`text-[11px] font-semibold shrink-0 ${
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
              {can('eecp.manage') && (
                <div className="flex items-center gap-1.5 pt-1 border-t border-slate-200/80">
                  {(['Available', 'In Use', 'Maintenance'] as MachineStatus[]).map((st) => (
                    <button
                      key={st}
                      type="button"
                      disabled={m.status === st}
                      onClick={() => void handleMachineStatus(m.id, st)}
                      className={`px-2 py-0.5 rounded text-[11px] font-medium border ${
                        m.status === st
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Main Split: Treatment Packages List + Session Log */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        {/* Packages List */}
        <section className="xl:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
          <div className="p-4 border-b border-slate-200 space-y-2.5">
            <h2 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
              <Activity className="w-4 h-4 text-[#DC2626]" aria-hidden="true" />
              <span>EECP Treatment Packages ({treatments.length})</span>
            </h2>
            <div className="flex gap-2">
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search patient or package code..."
                className="flex-1 min-w-0 px-3 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-200"
              />
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                aria-label="Filter treatment status"
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="ALL">All Statuses</option>
                {TREATMENT_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="divide-y divide-slate-100 max-h-[600px] overflow-y-auto">
            {treatments.map((t) => {
              const selected = activeTreatment?.id === t.id;
              const pct = Math.min(100, Math.round((t.completedSessionsCount / 35) * 100));
              return (
                <div
                  key={t.id}
                  onClick={() => setSelectedTreatmentId(t.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedTreatmentId(t.id);
                    }
                  }}
                  className={`p-4 cursor-pointer transition-colors ${
                    selected ? 'bg-red-50/60' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900 truncate">
                        {t.patientName} · <span className="font-mono text-slate-600">{t.patientCode}</span>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {t.treatmentCode} · Net {formatBdt(t.netPackagePaisa)} · {t.assignedDoctorName ?? 'Unassigned'}
                      </div>
                    </div>
                    <span
                      className={`text-[11px] font-semibold shrink-0 ${
                        t.status === 'Completed'
                          ? 'text-emerald-700'
                          : t.status === 'Active'
                            ? 'text-[#DC2626]'
                            : 'text-slate-600'
                      }`}
                    >
                      {t.status}
                    </span>
                  </div>

                  <div className="mt-2.5 flex items-center gap-3">
                    <div className="flex-1 h-2 bg-slate-200 rounded-full overflow-hidden">
                      <div
                        className={`h-full transition-all ${
                          t.completedSessionsCount === 35 ? 'bg-emerald-600' : 'bg-[#DC2626]'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span className="text-xs font-mono font-bold text-slate-900 tabular-nums shrink-0">
                      {t.completedSessionsCount}/35
                    </span>
                  </div>
                </div>
              );
            })}
            {treatments.length === 0 && (
              <div className="p-6 text-center text-xs text-slate-500">
                No EECP treatment packages match the current filter.
              </div>
            )}
          </div>
        </section>

        {/* Selected Treatment Session Ledger */}
        <section className="xl:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
          {!activeTreatment ? (
            <div className="p-8 text-center text-sm text-slate-500">
              Select a treatment package to view its 35-session clinical log.
            </div>
          ) : (
            <>
              <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="font-display text-base font-bold text-slate-900">
                      {activeTreatment.treatmentCode} — {activeTreatment.patientName}
                    </h2>
                    <Link
                      to={`/patients/${activeTreatment.patientId}`}
                      className="text-xs font-semibold text-[#DC2626] hover:underline"
                    >
                      View 360° Profile
                    </Link>
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5 tabular-nums">
                    Completed: <strong className="text-slate-900">{activeTreatment.completedSessionsCount}/35</strong> ·
                    Start {activeTreatment.startDate} · Expected {activeTreatment.expectedCompletionDate} · Net Fee{' '}
                    <strong className="text-slate-900">{formatBdt(activeTreatment.netPackagePaisa)}</strong>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {can('eecp.manage') && (
                    <select
                      aria-label="Change treatment status"
                      value={activeTreatment.status}
                      onChange={(e) =>
                        void handleTreatmentStatus(activeTreatment.id, e.target.value as TreatmentStatus)
                      }
                      className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white font-medium"
                    >
                      {TREATMENT_STATUSES.map((st) => (
                        <option key={st} value={st}>
                          Status: {st}
                        </option>
                      ))}
                    </select>
                  )}

                  {can('eecp.complete_session') &&
                    activeTreatment.completedSessionsCount < 35 &&
                    activeTreatment.status !== 'Discontinued' && (
                    <button
                      type="button"
                      onClick={() => openRecordSession(activeTreatment)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg text-xs font-semibold"
                    >
                      <Stethoscope className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Record / Complete Session</span>
                    </button>
                  )}
                </div>
              </div>

              {activeTreatment.status === 'Discontinued' && (
                <div className="px-4 py-2.5 bg-amber-50 border-b border-amber-200 text-xs text-amber-900 font-medium">
                  This treatment package is Discontinued. Recording or modifying sessions is disabled.
                </div>
              )}

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="py-2.5 px-3 font-semibold">#</th>
                      <th className="py-2.5 px-3 font-semibold">Date &amp; Time</th>
                      <th className="py-2.5 px-3 font-semibold">Machine</th>
                      <th className="py-2.5 px-3 font-semibold">Pre / Post BP</th>
                      <th className="py-2.5 px-3 font-semibold">Pulse</th>
                      <th className="py-2.5 px-3 font-semibold">D/S Ratio</th>
                      <th className="py-2.5 px-3 font-semibold">Operator</th>
                      <th className="py-2.5 px-3 font-semibold">Status</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activeSessions.map((ses) => {
                      const canEdit =
                        activeTreatment.status !== 'Discontinued' &&
                        (ses.status === 'Completed'
                          ? can('eecp.correct_session')
                          : can('eecp.complete_session'));
                      return (
                        <tr key={ses.id} className="hover:bg-slate-50/70">
                          <td className="py-2.5 px-3 font-mono font-bold text-slate-900 tabular-nums">
                            #{ses.sessionNumber}
                          </td>
                          <td className="py-2.5 px-3 tabular-nums">
                            <div className="font-medium text-slate-900">{ses.sessionDate}</div>
                            <div className="text-[11px] text-slate-500">
                              {ses.startTime}–{ses.endTime}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-slate-700">{ses.machineName}</td>
                          <td className="py-2.5 px-3 font-mono tabular-nums">
                            {ses.preBp || '—'} → {ses.postBp || '—'}
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums">
                            {ses.prePulse ?? '—'} / {ses.postPulse ?? '—'}
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums">{ses.dsRatio || '—'}</td>
                          <td className="py-2.5 px-3 text-slate-600">{ses.operatorName ?? '—'}</td>
                          <td className="py-2.5 px-3">
                            <span
                              className={`font-semibold ${
                                ses.status === 'Completed'
                                  ? 'text-emerald-700'
                                  : ses.status === 'Cancelled' || ses.status === 'Missed'
                                    ? 'text-[#DC2626]'
                                    : 'text-amber-700'
                              }`}
                            >
                              {ses.status}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            {canEdit && (
                              <button
                                type="button"
                                onClick={() => openEditSession(ses)}
                                className="inline-flex items-center gap-1 text-slate-600 hover:text-[#DC2626] font-medium"
                              >
                                <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>{ses.status === 'Completed' ? 'Correct' : 'Update'}</span>
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                    {activeSessions.length === 0 && (
                      <tr>
                        <td colSpan={9} className="py-8 text-center text-xs text-slate-500">
                          No EECP sessions recorded yet for this 35-session package.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      </div>

      {/* Create 35-Session Treatment Modal */}
      {showNewTreatment && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full border border-slate-200 shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">
                Create 35-Session EECP Package
              </h3>
              <button type="button" onClick={() => { setShowNewTreatment(false); setModalError(''); }} className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateTreatment} className="p-5 space-y-4 text-xs">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Patient *</label>
                <select
                  required
                  value={trtForm.patientId}
                  onChange={(e) => setTrtForm((f) => ({ ...f, patientId: e.target.value }))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Select patient...</option>
                  {(data?.patients ?? [])
                    .filter((p) => p.status !== 'Archived')
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.patientCode} — {p.fullName} ({p.phone})
                      </option>
                    ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Package Fee (BDT) *</label>
                  <input
                    type="number"
                    required
                    min={0}
                    value={trtForm.packageFeeBdt}
                    onChange={(e) => setTrtForm((f) => ({ ...f, packageFeeBdt: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg tabular-nums"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Discount (BDT)</label>
                  <input
                    type="number"
                    min={0}
                    value={trtForm.discountBdt}
                    onChange={(e) => setTrtForm((f) => ({ ...f, discountBdt: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg tabular-nums"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Start Date *</label>
                  <input
                    type="date"
                    required
                    value={trtForm.startDate}
                    onChange={(e) => setTrtForm((f) => ({ ...f, startDate: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Expected Completion *</label>
                  <input
                    type="date"
                    required
                    value={trtForm.expectedCompletionDate}
                    onChange={(e) =>
                      setTrtForm((f) => ({ ...f, expectedCompletionDate: e.target.value }))
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Supervising Cardiologist</label>
                <select
                  value={trtForm.assignedDoctorId}
                  onChange={(e) => setTrtForm((f) => ({ ...f, assignedDoctorId: e.target.value }))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Unassigned</option>
                  {(data?.doctors ?? []).map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} ({d.designation})
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => { setShowNewTreatment(false); setModalError(''); }}
                  className="px-4 py-2 border border-slate-300 rounded-lg font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg font-semibold"
                >
                  Create 35-Session Package
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Record / Correct Session Modal */}
      {showSessionModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-xl w-full border border-slate-200 shadow-xl overflow-hidden max-h-[92vh] overflow-y-auto">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">
                {editingSession
                  ? `Update / Correct EECP Session #${editingSession.sessionNumber}`
                  : 'Record / Complete EECP Session'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setShowSessionModal(false);
                  setEditingSession(null);
                  setModalError('');
                }}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveSession} className="p-5 space-y-4 text-xs">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Session # (1–35)</label>
                  <input
                    type="number"
                    min={1}
                    max={35}
                    required
                    value={sessionForm.sessionNumber}
                    onChange={(e) => setSessionForm((f) => ({ ...f, sessionNumber: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Status</label>
                  <select
                    value={sessionForm.status}
                    onChange={(e) =>
                      setSessionForm((f) => ({ ...f, status: e.target.value as SessionStatus }))
                    }
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    {SESSION_STATUSES.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Date</label>
                  <input
                    type="date"
                    required
                    value={sessionForm.sessionDate}
                    onChange={(e) => setSessionForm((f) => ({ ...f, sessionDate: e.target.value }))}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">D/S Ratio</label>
                  <input
                    type="text"
                    value={sessionForm.dsRatio}
                    onChange={(e) => setSessionForm((f) => ({ ...f, dsRatio: e.target.value }))}
                    placeholder="1.25"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Start Time</label>
                  <input
                    type="time"
                    required
                    value={sessionForm.startTime}
                    onChange={(e) => setSessionForm((f) => ({ ...f, startTime: e.target.value }))}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">End Time</label>
                  <input
                    type="time"
                    required
                    value={sessionForm.endTime}
                    onChange={(e) => setSessionForm((f) => ({ ...f, endTime: e.target.value }))}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Pre-BP</label>
                  <input
                    type="text"
                    value={sessionForm.preBp}
                    onChange={(e) => setSessionForm((f) => ({ ...f, preBp: e.target.value }))}
                    placeholder="130/80"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Post-BP</label>
                  <input
                    type="text"
                    value={sessionForm.postBp}
                    onChange={(e) => setSessionForm((f) => ({ ...f, postBp: e.target.value }))}
                    placeholder="122/78"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Pre-Pulse</label>
                  <input
                    type="number"
                    value={sessionForm.prePulse}
                    onChange={(e) => setSessionForm((f) => ({ ...f, prePulse: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Post-Pulse</label>
                  <input
                    type="number"
                    value={sessionForm.postPulse}
                    onChange={(e) => setSessionForm((f) => ({ ...f, postPulse: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div className="col-span-2">
                  <label className="block font-semibold text-slate-700 mb-1">EECP Machine / Bed *</label>
                  <select
                    required
                    value={sessionForm.machineId}
                    onChange={(e) => setSessionForm((f) => ({ ...f, machineId: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    {(data?.machines ?? []).map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.code} — {m.name} ({m.status})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">EECP Operator</label>
                  <select
                    value={sessionForm.operatorId}
                    onChange={(e) => setSessionForm((f) => ({ ...f, operatorId: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Unassigned</option>
                    {(data?.operators ?? []).map((op) => (
                      <option key={op.id} value={op.id}>
                        {op.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Reviewing Doctor</label>
                  <select
                    value={sessionForm.doctorId}
                    onChange={(e) => setSessionForm((f) => ({ ...f, doctorId: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Unassigned</option>
                    {(data?.doctors ?? []).map((doc) => (
                      <option key={doc.id} value={doc.id}>
                        {doc.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Clinical Notes</label>
                <textarea
                  rows={2}
                  value={sessionForm.notes}
                  onChange={(e) => setSessionForm((f) => ({ ...f, notes: e.target.value }))}
                  placeholder="Patient tolerance, cuff pressure, symptoms..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>

              {editingSession?.status === 'Completed' && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg">
                  <label className="block font-semibold text-amber-900 mb-1">
                    Audit Correction Reason * (min 5 characters)
                  </label>
                  <input
                    type="text"
                    required
                    minLength={5}
                    value={sessionForm.correctionReason}
                    onChange={(e) =>
                      setSessionForm((f) => ({ ...f, correctionReason: e.target.value }))
                    }
                    placeholder="Reason for correcting an already-completed clinical session..."
                    className="w-full px-3 py-2 border border-amber-300 rounded-lg bg-white"
                  />
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowSessionModal(false);
                    setEditingSession(null);
                    setModalError('');
                  }}
                  className="px-4 py-2 border border-slate-300 rounded-lg font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg font-semibold"
                >
                  {editingSession ? 'Save Session Update' : 'Save EECP Session'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
