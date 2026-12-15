import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Edit3, HeartPulse, Plus, Settings2, Stethoscope, X } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { getDhakaDateIso } from '../shared/date.ts';
import { formatBdt } from '../shared/money.ts';
import type {
  Cabin,
  DetoxSession,
  Doctor,
  Patient,
  PaymentDeadlineStatus,
  ServiceEnrollment,
  SessionStatus,
  StaffProfile,
  TreatmentStatus,
} from '../shared/types.ts';

type ServiceStatus = TreatmentStatus;

function computeDurationMinutes(startTime: string, endTime: string): number {
  const [sh, sm] = startTime.split(':').map(Number);
  const [eh, em] = endTime.split(':').map(Number);
  if ([sh, sm, eh, em].some((n) => Number.isNaN(n))) return 60;
  const diff = eh * 60 + em - (sh * 60 + sm);
  return diff > 0 ? diff : 60;
}

interface EnrichedDetoxEnrollment extends ServiceEnrollment {
  patientName: string;
  patientCode: string;
  patientPhone: string;
  assignedDoctorName: string | null;
  netChargePaisa: number;
  verifiedPaymentsPaisa: number;
  pendingPaymentsPaisa: number;
  verifiedRefundsPaisa: number;
  remainingBalancePaisa: number;
  paymentDeadlineStatus: PaymentDeadlineStatus;
}

interface DetoxPayload {
  enrollments: EnrichedDetoxEnrollment[];
  sessions: DetoxSession[];
  patients: Patient[];
  doctors: Doctor[];
  cabins: Cabin[];
  staff: StaffProfile[];
}

const ENROLLMENT_STATUSES: ServiceStatus[] = ['Planned', 'Active', 'On Hold', 'Completed', 'Discontinued'];
const SESSION_STATUSES: SessionStatus[] = ['Completed', 'Scheduled', 'In Progress', 'Cancelled', 'Missed'];

export function DetoxPage() {
  const { can } = useAuth();
  const [data, setData] = useState<DetoxPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [feedback, setFeedback] = useState('');

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const [showNewModal, setShowNewModal] = useState(false);
  const [showPlanModal, setShowPlanModal] = useState(false);
  const [showSessionModal, setShowSessionModal] = useState(false);
  const [editingSession, setEditingSession] = useState<DetoxSession | null>(null);

  const today = getDhakaDateIso();

  const [newForm, setNewForm] = useState({
    patientId: '',
    assignedDoctorId: '',
    targetSessions: '20',
    packageFeeBdt: '35000',
    discountBdt: '0',
    startDate: today,
    expectedCompletionDate: getDhakaDateIso(30),
    notes: '',
  });

  const [planForm, setPlanForm] = useState({
    id: '',
    assignedDoctorId: '',
    targetSessions: '20',
    expectedCompletionDate: getDhakaDateIso(30),
    status: 'Active' as ServiceStatus,
    notes: '',
  });

  const [sessionForm, setSessionForm] = useState({
    serviceEnrollmentId: '',
    sessionNumber: '1',
    sessionDate: today,
    startTime: '11:00',
    durationMinutes: '60',
    cabinId: '',
    doctorId: '',
    staffId: '',
    detoxRegimen: 'EDTA Chelation & Antioxidant IV Drip',
    vitalsNotes: 'BP 126/80 · Pulse 74 · Tolerated well',
    notes: '',
    status: 'Completed' as SessionStatus,
    correctionReason: '',
  });

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<DetoxPayload>('/api/detox');
      setData(res);
      if (!selectedId && res.enrollments.length > 0) {
        setSelectedId(res.enrollments[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Detox enrollments.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const openNewEnrollment = () => {
    setModalError('');
    setNewForm({
      patientId: data?.patients[0]?.id ?? '',
      assignedDoctorId: data?.doctors.find((d) => d.status === 'Active')?.id ?? '',
      targetSessions: '20',
      packageFeeBdt: '35000',
      discountBdt: '0',
      startDate: today,
      expectedCompletionDate: getDhakaDateIso(30),
      notes: '',
    });
    setShowNewModal(true);
  };

  const openEditPlan = (enr: EnrichedDetoxEnrollment) => {
    setModalError('');
    setPlanForm({
      id: enr.id,
      assignedDoctorId: enr.assignedDoctorId ?? '',
      targetSessions: String(enr.targetSessions ?? 20),
      expectedCompletionDate: enr.expectedCompletionDate,
      status: enr.status,
      notes: enr.notes,
    });
    setShowPlanModal(true);
  };

  const openRecordSession = (enr: EnrichedDetoxEnrollment) => {
    const enrSessions = (data?.sessions ?? []).filter((s) => s.enrollmentId === enr.id);
    const target = enr.targetSessions ?? 20;
    const completedNums = new Set(
      enrSessions.filter((s) => s.status === 'Completed').map((s) => s.sessionNumber),
    );
    let nextNum = 1;
    while (nextNum <= target && completedNums.has(nextNum)) nextNum++;
    if (nextNum > target) nextNum = target;

    const detoxCabin =
      data?.cabins.find((c) => c.cabinType === 'Detox' && c.status === 'Available') ??
      data?.cabins.find((c) => c.status === 'Available') ??
      data?.cabins[0];

    setEditingSession(null);
    setModalError('');
    setSessionForm({
      serviceEnrollmentId: enr.id,
      sessionNumber: String(nextNum),
      sessionDate: today,
      startTime: '11:00',
      durationMinutes: '60',
      cabinId: detoxCabin?.id ?? '',
      doctorId: enr.assignedDoctorId ?? data?.doctors[0]?.id ?? '',
      staffId: data?.staff[0]?.id ?? '',
      detoxRegimen: 'EDTA Chelation & Antioxidant IV Protocol',
      vitalsNotes: 'BP 126/80 · Pulse 74 · SpO2 98%',
      notes: '',
      status: 'Completed',
      correctionReason: '',
    });
    setShowSessionModal(true);
  };

  const openEditSession = (ses: DetoxSession) => {
    setEditingSession(ses);
    setModalError('');
    setSessionForm({
      serviceEnrollmentId: ses.enrollmentId,
      sessionNumber: String(ses.sessionNumber),
      sessionDate: ses.sessionDate,
      startTime: ses.startTime,
      durationMinutes: String(computeDurationMinutes(ses.startTime, ses.endTime)),
      cabinId: ses.cabinId ?? '',
      doctorId: ses.doctorId ?? '',
      staffId: ses.staffId ?? '',
      detoxRegimen: ses.detoxRegimen,
      vitalsNotes: ses.vitalsNotes,
      notes: ses.notes,
      status: ses.status,
      correctionReason: '',
    });
    setShowSessionModal(true);
  };

  const handleCreateEnrollment = async (e: FormEvent) => {
    e.preventDefault();
    setModalError('');
    setFeedback('');
    try {
      const res = await apiFetch<{ enrollment: ServiceEnrollment }>('/api/detox', {
        method: 'POST',
        body: JSON.stringify({
          patientId: newForm.patientId,
          assignedDoctorId: newForm.assignedDoctorId || null,
          targetSessions: Number(newForm.targetSessions),
          packageFeeBdt: Number(newForm.packageFeeBdt),
          discountBdt: Number(newForm.discountBdt || 0),
          startDate: newForm.startDate,
          expectedCompletionDate: newForm.expectedCompletionDate,
          notes: newForm.notes,
        }),
      });
      setShowNewModal(false);
      setSelectedId(res.enrollment.id);
      setFeedback(
        `Enrolled ${res.enrollment.enrollmentCode} with ${res.enrollment.targetSessions} prescribed Detox sessions.`,
      );
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to create Detox enrollment.');
    }
  };

  const handleUpdatePlan = async (e: FormEvent) => {
    e.preventDefault();
    setModalError('');
    setFeedback('');
    try {
      await apiFetch(`/api/detox/${planForm.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          assignedDoctorId: planForm.assignedDoctorId || null,
          targetSessions: Number(planForm.targetSessions),
          expectedCompletionDate: planForm.expectedCompletionDate,
          status: planForm.status,
          notes: planForm.notes,
        }),
      });
      setShowPlanModal(false);
      setFeedback('Updated Detox plan and session target.');
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to update Detox plan.');
    }
  };

  const handleSaveSession = async (e: FormEvent) => {
    e.preventDefault();
    setModalError('');
    setFeedback('');
    try {
      const payload = {
        sessionNumber: Number(sessionForm.sessionNumber),
        sessionDate: sessionForm.sessionDate,
        startTime: sessionForm.startTime,
        durationMinutes: Number(sessionForm.durationMinutes),
        cabinId: sessionForm.cabinId || null,
        doctorId: sessionForm.doctorId || null,
        staffId: sessionForm.staffId || null,
        detoxRegimen: sessionForm.detoxRegimen,
        vitalsNotes: sessionForm.vitalsNotes,
        notes: sessionForm.notes,
        status: sessionForm.status,
        correctionReason: sessionForm.correctionReason || undefined,
      };
      if (editingSession) {
        await apiFetch(`/api/detox/sessions/${editingSession.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setFeedback(`Updated Detox Session #${sessionForm.sessionNumber}.`);
      } else {
        await apiFetch(`/api/detox/${sessionForm.serviceEnrollmentId}/sessions`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setFeedback(`Recorded Detox Session #${sessionForm.sessionNumber} (${sessionForm.status}).`);
      }
      setShowSessionModal(false);
      setEditingSession(null);
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to save Detox session.');
    }
  };

  if (loading && !data) {
    return <div className="p-8 text-sm text-slate-500">Loading Detox Medicine programs...</div>;
  }

  const enrollments = (data?.enrollments ?? []).filter((enr) => {
    if (statusFilter !== 'ALL' && enr.status !== statusFilter) return false;
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      enr.enrollmentCode.toLowerCase().includes(q) ||
      enr.patientName.toLowerCase().includes(q) ||
      enr.patientCode.toLowerCase().includes(q)
    );
  });

  const activeEnrollment =
    data?.enrollments.find((e) => e.id === selectedId) ?? enrollments[0] ?? null;
  const activeTarget = activeEnrollment?.targetSessions ?? 20;
  const activeSessions = activeEnrollment
    ? (data?.sessions ?? [])
        .filter((s) => s.enrollmentId === activeEnrollment.id)
        .sort((a, b) => a.sessionNumber - b.sessionNumber)
    : [];

  return (
    <div className="space-y-5">
      {error && (
        <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-4 py-3 rounded-xl text-sm flex items-center justify-between gap-3">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} className="text-xs font-semibold underline">
            Dismiss
          </button>
        </div>
      )}
      {feedback && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-xl text-sm flex items-center justify-between gap-3">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback('')} className="text-xs font-semibold underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-sm font-bold text-slate-900">
            Detox Medicine Enrollments (20–25 Session Flexible Plans)
          </h2>
          <p className="text-xs text-slate-500">
            Prescribed 20 to 25 sessions per patient · 45-day payment deadline · Cabin-linked clinical log
          </p>
        </div>
        {can('detox.create') && (
          <button
            type="button"
            onClick={openNewEnrollment}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg text-xs font-semibold"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>New Detox Enrollment</span>
          </button>
        )}
      </div>

      {/* Split Layout */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <section className="xl:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
          <div className="p-4 border-b border-slate-200 space-y-2.5">
            <h3 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
              <HeartPulse className="w-4 h-4 text-[#DC2626]" aria-hidden="true" />
              <span>Enrollments ({enrollments.length})</span>
            </h3>
            <div className="flex gap-2">
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search patient or DTX code..."
                className="flex-1 min-w-0 px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
              />
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                aria-label="Filter detox enrollment status"
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="ALL">All Statuses</option>
                {ENROLLMENT_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="divide-y divide-slate-100 max-h-[600px] overflow-y-auto">
            {enrollments.map((enr) => {
              const target = enr.targetSessions ?? 20;
              const pct = Math.min(100, Math.round((enr.completedSessionsCount / target) * 100));
              const selected = activeEnrollment?.id === enr.id;
              return (
                <div
                  key={enr.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedId(enr.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedId(enr.id);
                    }
                  }}
                  className={`p-4 cursor-pointer transition-colors ${
                    selected ? 'bg-red-50/60' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900 truncate">
                        {enr.patientName} · <span className="font-mono text-slate-600">{enr.patientCode}</span>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {enr.enrollmentCode} · Net {formatBdt(enr.netChargePaisa)} · Due{' '}
                        <span className={enr.remainingBalancePaisa > 0 ? 'font-semibold text-[#DC2626]' : 'text-emerald-700'}>
                          {formatBdt(enr.remainingBalancePaisa)}
                        </span>
                      </div>
                    </div>
                    <span
                      className={`text-[11px] font-semibold shrink-0 ${
                        enr.status === 'Completed'
                          ? 'text-emerald-700'
                          : enr.status === 'Active'
                            ? 'text-[#DC2626]'
                            : 'text-slate-600'
                      }`}
                    >
                      {enr.status}
                    </span>
                  </div>

                  <div className="mt-2.5 flex items-center gap-3">
                    <div className="flex-1 h-2 bg-slate-200 rounded-full overflow-hidden">
                      <div
                        className={`h-full transition-all ${
                          enr.completedSessionsCount >= target ? 'bg-emerald-600' : 'bg-[#DC2626]'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span className="text-xs font-mono font-bold text-slate-900 tabular-nums shrink-0">
                      {enr.completedSessionsCount}/{target}
                    </span>
                  </div>
                </div>
              );
            })}
            {enrollments.length === 0 && (
              <div className="p-6 text-center text-xs text-slate-500">
                No Detox enrollments match the current filter.
              </div>
            )}
          </div>
        </section>

        <section className="xl:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
          {!activeEnrollment ? (
            <div className="p-8 text-center text-sm text-slate-500">
              Select a Detox enrollment to manage prescribed sessions and daily IV clinical records.
            </div>
          ) : (
            <>
              <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="font-display text-base font-bold text-slate-900">
                      {activeEnrollment.enrollmentCode} — {activeEnrollment.patientName}
                    </h3>
                    <Link
                      to={`/patients/${activeEnrollment.patientId}`}
                      className="text-xs font-semibold text-[#DC2626] hover:underline"
                    >
                      View 360° Profile
                    </Link>
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5 tabular-nums">
                    Progress: <strong className="text-slate-900">{activeEnrollment.completedSessionsCount}/{activeTarget}</strong> ·
                    Doctor: {activeEnrollment.assignedDoctorName ?? 'Unassigned'} · Deadline{' '}
                    <span className={activeEnrollment.paymentDeadlineStatus.isOverdue ? 'font-semibold text-[#DC2626]' : 'font-medium text-slate-800'}>
                      {activeEnrollment.paymentDeadlineStatus.deadlineDate} (
                      {activeEnrollment.paymentDeadlineStatus.remainingBalancePaisa <= 0
                        ? 'Cleared'
                        : activeEnrollment.paymentDeadlineStatus.isOverdue
                          ? 'Overdue'
                          : `${activeEnrollment.paymentDeadlineStatus.daysRemaining}d left`}
                      )
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {can('detox.edit') && (
                    <button
                      type="button"
                      onClick={() => openEditPlan(activeEnrollment)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 rounded-lg text-xs font-medium text-slate-700"
                    >
                      <Settings2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Edit Plan</span>
                    </button>
                  )}
                  {can('detox.record_session') &&
                    activeEnrollment.completedSessionsCount < activeTarget &&
                    activeEnrollment.status !== 'Discontinued' && (
                      <button
                        type="button"
                        onClick={() => openRecordSession(activeEnrollment)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg text-xs font-semibold"
                      >
                        <Stethoscope className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Record Detox Session</span>
                      </button>
                    )}
                </div>
              </div>

              {activeEnrollment.status === 'Discontinued' && (
                <div className="px-4 py-2.5 bg-amber-50 border-b border-amber-200 text-xs text-amber-900 font-medium">
                  This Detox enrollment is Discontinued. Recording or modifying sessions is disabled.
                </div>
              )}

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="py-2.5 px-2.5 font-semibold">#</th>
                      <th className="py-2.5 px-2.5 font-semibold whitespace-nowrap">Date &amp; Time</th>
                      <th className="py-2.5 px-2.5 font-semibold whitespace-nowrap">Cabin</th>
                      <th className="py-2.5 px-2.5 font-semibold">Regimen</th>
                      <th className="py-2.5 px-2.5 font-semibold">Vitals</th>
                      <th className="py-2.5 px-2.5 font-semibold">Status</th>
                      <th className="py-2.5 px-2.5 font-semibold text-right whitespace-nowrap">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activeSessions.map((ses) => {
                      const canEdit =
                        activeEnrollment.status !== 'Discontinued' &&
                        (ses.status === 'Completed'
                          ? can('detox.correct_session')
                          : can('detox.record_session'));
                      return (
                        <tr key={ses.id} className="hover:bg-slate-50/70">
                          <td className="py-2.5 px-2.5 font-mono font-bold text-slate-900 tabular-nums whitespace-nowrap">
                            #{ses.sessionNumber}
                          </td>
                          <td className="py-2.5 px-2.5 tabular-nums whitespace-nowrap">
                            <div className="font-medium text-slate-900">{ses.sessionDate}</div>
                            <div className="text-[11px] text-slate-500">
                              {ses.startTime}–{ses.endTime} ({computeDurationMinutes(ses.startTime, ses.endTime)}m)
                            </div>
                          </td>
                          <td className="py-2.5 px-2.5 text-slate-700 whitespace-nowrap">{ses.cabinNumber ? `Cabin ${ses.cabinNumber}` : '—'}</td>
                          <td className="py-2.5 px-2.5 text-slate-700 max-w-[125px] truncate" title={ses.detoxRegimen}>
                            {ses.detoxRegimen || '—'}
                          </td>
                          <td className="py-2.5 px-2.5 text-slate-600 max-w-[115px] truncate" title={ses.vitalsNotes}>
                            {ses.vitalsNotes || '—'}
                          </td>
                          <td className="py-2.5 px-2.5 whitespace-nowrap">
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
                          <td className="py-2.5 px-2.5 text-right whitespace-nowrap">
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
                        <td colSpan={7} className="py-8 text-center text-xs text-slate-500">
                          No Detox sessions recorded yet for this {activeTarget}-session plan.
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

      {/* Create Detox Enrollment Modal */}
      {showNewModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full border border-slate-200 shadow-xl overflow-hidden max-h-[92vh] overflow-y-auto">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">
                New Detox Medicine Enrollment (20–25 Sessions)
              </h3>
              <button type="button" onClick={() => setShowNewModal(false)} className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateEnrollment} className="p-5 space-y-4 text-xs">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Patient *</label>
                <select
                  required
                  value={newForm.patientId}
                  onChange={(e) => setNewForm((f) => ({ ...f, patientId: e.target.value }))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Select patient...</option>
                  {(data?.patients ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.patientCode} — {p.fullName} ({p.phone})
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Prescribed Sessions (20–25) *</label>
                  <input
                    type="number"
                    required
                    min={20}
                    max={25}
                    value={newForm.targetSessions}
                    onChange={(e) => setNewForm((f) => ({ ...f, targetSessions: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Supervising Doctor</label>
                  <select
                    value={newForm.assignedDoctorId}
                    onChange={(e) => setNewForm((f) => ({ ...f, assignedDoctorId: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Unassigned</option>
                    {(data?.doctors ?? []).filter((d) => d.status === 'Active').map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({d.specialization})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Package Fee (BDT) *</label>
                  <input
                    type="number"
                    required
                    min={0}
                    value={newForm.packageFeeBdt}
                    onChange={(e) => setNewForm((f) => ({ ...f, packageFeeBdt: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg tabular-nums"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Discount (BDT)</label>
                  <input
                    type="number"
                    min={0}
                    value={newForm.discountBdt}
                    onChange={(e) => setNewForm((f) => ({ ...f, discountBdt: e.target.value }))}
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
                    value={newForm.startDate}
                    onChange={(e) => setNewForm((f) => ({ ...f, startDate: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Expected Completion *</label>
                  <input
                    type="date"
                    required
                    value={newForm.expectedCompletionDate}
                    onChange={(e) => setNewForm((f) => ({ ...f, expectedCompletionDate: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Clinical Protocol Notes</label>
                <textarea
                  rows={2}
                  value={newForm.notes}
                  onChange={(e) => setNewForm((f) => ({ ...f, notes: e.target.value }))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowNewModal(false)} className="px-4 py-2 border border-slate-300 rounded-lg">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg font-semibold">
                  Create Detox Enrollment
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Detox Plan Modal */}
      {showPlanModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">Edit Detox Plan</h3>
              <button type="button" onClick={() => setShowPlanModal(false)} className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleUpdatePlan} className="p-5 space-y-3 text-xs">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Prescribed Sessions (20–25)</label>
                  <input
                    type="number"
                    min={20}
                    max={25}
                    required
                    value={planForm.targetSessions}
                    onChange={(e) => setPlanForm((f) => ({ ...f, targetSessions: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Enrollment Status</label>
                  <select
                    value={planForm.status}
                    onChange={(e) => setPlanForm((f) => ({ ...f, status: e.target.value as ServiceStatus }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    {ENROLLMENT_STATUSES.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Expected Completion</label>
                  <input
                    type="date"
                    required
                    value={planForm.expectedCompletionDate}
                    onChange={(e) => setPlanForm((f) => ({ ...f, expectedCompletionDate: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Supervising Doctor</label>
                  <select
                    value={planForm.assignedDoctorId}
                    onChange={(e) => setPlanForm((f) => ({ ...f, assignedDoctorId: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Unassigned</option>
                    {(data?.doctors ?? []).map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Notes</label>
                <textarea
                  rows={2}
                  value={planForm.notes}
                  onChange={(e) => setPlanForm((f) => ({ ...f, notes: e.target.value }))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowPlanModal(false)} className="px-4 py-2 border border-slate-300 rounded-lg">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-[#DC2626] text-white rounded-lg font-semibold">
                  Save Plan
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Record / Correct Detox Session Modal */}
      {showSessionModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-xl w-full border border-slate-200 shadow-xl overflow-hidden max-h-[92vh] overflow-y-auto">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">
                {editingSession
                  ? `Update / Correct Detox Session #${editingSession.sessionNumber}`
                  : 'Record Detox Medicine Session'}
              </h3>
              <button type="button" onClick={() => { setShowSessionModal(false); setEditingSession(null); }} className="p-1 text-slate-400 hover:text-slate-700">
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
                  <label className="block font-semibold text-slate-700 mb-1">
                    Session # (1–{activeTarget})
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={activeTarget}
                    required
                    value={sessionForm.sessionNumber}
                    onChange={(e) => setSessionForm((f) => ({ ...f, sessionNumber: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Status</label>
                  <select
                    value={sessionForm.status}
                    onChange={(e) => setSessionForm((f) => ({ ...f, status: e.target.value as SessionStatus }))}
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
                  <label className="block font-semibold text-slate-700 mb-1">Duration (min)</label>
                  <input
                    type="number"
                    min={15}
                    max={240}
                    required
                    value={sessionForm.durationMinutes}
                    onChange={(e) => setSessionForm((f) => ({ ...f, durationMinutes: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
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
                  <label className="block font-semibold text-slate-700 mb-1">Cabin</label>
                  <select
                    value={sessionForm.cabinId}
                    onChange={(e) => setSessionForm((f) => ({ ...f, cabinId: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Unassigned</option>
                    {(data?.cabins ?? []).filter((c) => c.status !== 'Inactive').map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.cabinNumber} — {c.cabinName} ({c.cabinType})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Doctor</label>
                  <select
                    value={sessionForm.doctorId}
                    onChange={(e) => setSessionForm((f) => ({ ...f, doctorId: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Unassigned</option>
                    {(data?.doctors ?? []).map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Detox Regimen / Infusion</label>
                <input
                  type="text"
                  value={sessionForm.detoxRegimen}
                  onChange={(e) => setSessionForm((f) => ({ ...f, detoxRegimen: e.target.value }))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Vitals &amp; Tolerance</label>
                  <input
                    type="text"
                    value={sessionForm.vitalsNotes}
                    onChange={(e) => setSessionForm((f) => ({ ...f, vitalsNotes: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Attending Staff</label>
                  <select
                    value={sessionForm.staffId}
                    onChange={(e) => setSessionForm((f) => ({ ...f, staffId: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Unassigned</option>
                    {(data?.staff ?? []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.designation})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Session Notes</label>
                <textarea
                  rows={2}
                  value={sessionForm.notes}
                  onChange={(e) => setSessionForm((f) => ({ ...f, notes: e.target.value }))}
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
                    onChange={(e) => setSessionForm((f) => ({ ...f, correctionReason: e.target.value }))}
                    placeholder="Reason for modifying a completed Detox session..."
                    className="w-full px-3 py-2 border border-amber-300 rounded-lg bg-white"
                  />
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => { setShowSessionModal(false); setEditingSession(null); }} className="px-4 py-2 border border-slate-300 rounded-lg">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg font-semibold">
                  {editingSession ? 'Save Session Update' : 'Save Detox Session'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
