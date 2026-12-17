import { useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, CalendarClock, Edit3, Printer, Save, X } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { PrintClinicLetterhead } from '../components/ClinicLogo.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import {
  DIET_ADHERENCE_LABELS,
  SERVICE_TYPE_LABELS,
  formatEecpProgressText,
  formatEnrollmentTargetLabel,
  getDietAdherenceBadgeClasses,
  getServiceBadgeClasses,
} from '../lib/clinicUi.ts';
import { getDhakaDateIso } from '../shared/date.ts';
import { formatBdt } from '../shared/money.ts';
import type {
  Appointment,
  AuditLog,
  ConsultationEntitlementResult,
  DetoxSession,
  DietCard,
  DietDailyLog,
  Doctor,
  EecpSession,
  EecpTreatment,
  InstallmentPlan,
  Patient,
  Payment,
  PaymentDeadlineStatus,
  Refund,
  SeminarRegistration,
  ServiceEnrollment,
  StaffProfile,
} from '../shared/types.ts';

interface EnrichedEnrollment extends ServiceEnrollment {
  assignedDoctorName?: string | null;
  netChargePaisa: number | null;
  verifiedPaymentsPaisa: number | null;
  pendingPaymentsPaisa: number | null;
  verifiedRefundsPaisa: number | null;
  remainingBalancePaisa: number | null;
  paymentDeadlineStatus: PaymentDeadlineStatus;
}

interface EnrichedConsultation extends Appointment {
  netChargePaisa: number | null;
  verifiedPaymentsPaisa: number | null;
  pendingPaymentsPaisa: number | null;
  verifiedRefundsPaisa: number | null;
  remainingBalancePaisa: number | null;
}

interface ProfilePayload {
  patient: Patient;
  doctors?: StaffProfile[];
  doctorsCatalog?: Doctor[];
  sourceLead: SeminarRegistration | null;
  treatments: EecpTreatment[];
  sessions: EecpSession[];
  serviceEnrollments: EnrichedEnrollment[];
  detoxEnrollments: EnrichedEnrollment[];
  detoxSessions: DetoxSession[];
  dietCards: DietCard[];
  dietDailyLogs: DietDailyLog[];
  appointments: Appointment[];
  consultations: EnrichedConsultation[];
  consultationEntitlement: ConsultationEntitlementResult;
  payments: Payment[];
  installments: InstallmentPlan[];
  refunds: Refund[];
  financialSummary: {
    netPackageTotalPaisa: number;
    consultationFeesTotalPaisa?: number;
    verifiedPaymentsTotalPaisa: number;
    pendingPaymentsTotalPaisa: number;
    verifiedRefundsTotalPaisa: number;
    remainingBalancePaisa: number;
  } | null;
  activityHistory: AuditLog[];
}

type ProfileTab =
  | 'overview'
  | 'eecp'
  | 'detox'
  | 'diet'
  | 'consultations'
  | 'financials'
  | 'activity';

export function PatientProfilePage() {
  const { id } = useParams<{ id: string }>();
  const { can, isSuperAdmin } = useAuth();
  const [data, setData] = useState<ProfilePayload | null>(null);
  const [tab, setTab] = useState<ProfileTab>('overview');
  const [notesDraft, setNotesDraft] = useState('');
  const [statusDraft, setStatusDraft] = useState<Patient['status']>('Active');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notesError, setNotesError] = useState('');
  const [modalError, setModalError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [showEditModal, setShowEditModal] = useState(false);

  const [extendTarget, setExtendTarget] = useState<EnrichedEnrollment | null>(null);
  const [extendDate, setExtendDate] = useState('');
  const [extendReason, setExtendReason] = useState('');

  const [editForm, setEditForm] = useState({
    fullName: '',
    phone: '',
    age: '50',
    gender: 'Male' as Patient['gender'],
    address: '',
    areaThana: '',
    emergencyContact: '',
    assignedDoctorId: '',
    existingConditions: '',
    currentMedications: '',
    allergies: '',
    medicalHistory: '',
  });

  const canExtendDeadline = isSuperAdmin || can('payments.verify') || can('settings.manage');

  const load = async () => {
    if (!id) return;
    setLoading(true);
    setLoadError('');
    try {
      const res = await apiFetch<ProfilePayload>(`/api/patients/${id}/profile`);
      setData(res);
      setNotesDraft(res.patient.clinicalNotes);
      setStatusDraft(res.patient.status);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load patient profile.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [id]);

  const openEditDemographics = () => {
    if (!data) return;
    const p = data.patient;
    setModalError('');
    setFeedback('');
    setEditForm({
      fullName: p.fullName,
      phone: p.phone,
      age: String(p.age),
      gender: p.gender,
      address: p.address,
      areaThana: p.areaThana,
      emergencyContact: p.emergencyContact,
      assignedDoctorId: p.assignedDoctorRecordId ?? p.assignedDoctorId ?? '',
      existingConditions: p.existingConditions,
      currentMedications: p.currentMedications,
      allergies: p.allergies,
      medicalHistory: p.medicalHistory,
    });
    setShowEditModal(true);
  };

  const handleSaveDemographics = async (e: FormEvent) => {
    e.preventDefault();
    if (!id) return;
    setModalError('');
    try {
      await apiFetch(`/api/patients/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          ...editForm,
          age: Number(editForm.age),
          assignedDoctorId: editForm.assignedDoctorId || null,
        }),
      });
      setShowEditModal(false);
      setFeedback('Patient demographics & medical history updated.');
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to update patient.');
    }
  };

  const handleSaveNotes = async (e: FormEvent) => {
    e.preventDefault();
    if (!id) return;
    setNotesError('');
    setFeedback('');
    try {
      await apiFetch(`/api/patients/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ clinicalNotes: notesDraft, status: statusDraft }),
      });
      setFeedback('Patient clinical notes & status saved.');
      await load();
    } catch (err) {
      setNotesError(err instanceof Error ? err.message : 'Unable to update patient.');
    }
  };

  const openExtendModal = (enrollment: EnrichedEnrollment) => {
    const current = enrollment.paymentDeadlineStatus.deadlineDate || getDhakaDateIso();
    const dt = new Date(`${current}T00:00:00Z`);
    dt.setUTCDate(dt.getUTCDate() + 15);
    setModalError('');
    setExtendTarget(enrollment);
    setExtendDate(dt.toISOString().slice(0, 10));
    setExtendReason('');
  };

  const handleExtendDeadline = async (e: FormEvent) => {
    e.preventDefault();
    if (!extendTarget) return;
    setModalError('');
    try {
      await apiFetch(`/api/service-enrollments/${extendTarget.id}/extend-deadline`, {
        method: 'POST',
        body: JSON.stringify({
          nextDeadlineDate: extendDate,
          reason: extendReason.trim(),
        }),
      });
      setFeedback(
        `Extended payment deadline for ${extendTarget.enrollmentCode} to ${extendDate}.`,
      );
      setExtendTarget(null);
      setExtendReason('');
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to extend payment deadline.');
    }
  };

  if (loading && !data) {
    return <div className="text-xs text-slate-500 p-6">Loading patient profile...</div>;
  }
  if (!data) {
    return (
      <div className="bg-white border border-red-200 rounded-xl p-6 text-xs text-red-800">
        {loadError || 'Patient not found.'}
      </div>
    );
  }

  const { patient, financialSummary } = data;
  const showFinancials = can('payments.view') && financialSummary !== null;
  const showAudit = can('audit.view');
  const serviceEnrollments = data.serviceEnrollments ?? [];
  const detoxEnrollments = data.detoxEnrollments ?? [];
  const detoxSessions = data.detoxSessions ?? [];
  const dietCards = data.dietCards ?? [];
  const dietDailyLogs = data.dietDailyLogs ?? [];
  const consultations = data.consultations ?? [];
  const eecpEnrollments = serviceEnrollments.filter((se) => se.serviceType === 'EECP');
  const doctorOptions =
    (data.doctorsCatalog ?? []).length > 0
      ? (data.doctorsCatalog ?? []).map((d) => ({
          id: d.id,
          label: `${d.name} (${d.specialization || 'Doctor'})`,
        }))
      : (data.doctors ?? []).map((d) => ({
          id: d.id,
          label: `${d.name} (${d.designation})`,
        }));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 no-print">
        <Link
          to="/patients"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 hover:text-[#DC2626]"
        >
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          <span>Back to Patients</span>
        </Link>
        <div className="flex items-center gap-2.5 flex-wrap">
          {feedback && <span className="text-xs font-semibold text-emerald-700">{feedback}</span>}
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 rounded-lg text-xs font-semibold text-slate-800"
          >
            <Printer className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Print Profile</span>
          </button>
          {can('patients.edit') && (
            <button
              type="button"
              onClick={openEditDemographics}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 rounded-lg text-xs font-semibold text-slate-800"
            >
              <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Edit Demographics</span>
            </button>
          )}
        </div>
      </div>

      {/* Printable Patient Document Letterhead */}
      <PrintClinicLetterhead
        className="hidden print-flex bg-white"
        documentTitle="Patient 360° Clinical Profile"
        subtitle={patient.patientCode}
        rightMeta={`Registered ${patient.registrationDate}`}
      />

      {/* Patient Summary Header */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="text-xs font-mono text-slate-500">
            {patient.patientCode} · Registered {patient.registrationDate} · {patient.registrationSource}
          </div>
          <h2 className="mt-1 font-display text-xl font-bold text-slate-900">{patient.fullName}</h2>
          <div className="mt-1 text-xs text-slate-600">
            {patient.phone} · {patient.age} yrs · {patient.gender} · {patient.areaThana} · Doctor:{' '}
            <strong>{patient.assignedDoctorName ?? 'Unassigned'}</strong>
          </div>
          {serviceEnrollments.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {Array.from(new Set(serviceEnrollments.map((se) => se.serviceType))).map((svc) => (
                <span
                  key={svc}
                  className={`inline-flex items-center px-2 py-0.5 rounded border text-[11px] font-semibold ${getServiceBadgeClasses(svc)}`}
                >
                  {SERVICE_TYPE_LABELS[svc]}
                </span>
              ))}
            </div>
          )}
          {data.sourceLead && (
            <div className="mt-1.5 text-xs text-slate-500">
              Converted from Seminar Lead {data.sourceLead.registrationCode}
            </div>
          )}
        </div>

        {showFinancials && financialSummary && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-right">
            <div className="p-2.5 bg-slate-50 rounded-lg border border-slate-200">
              <div className="text-[11px] text-slate-500">Net Services &amp; Fees</div>
              <div className="font-mono font-bold text-sm tabular-nums text-slate-900">
                {formatBdt(
                  financialSummary.netPackageTotalPaisa +
                    (financialSummary.consultationFeesTotalPaisa ?? 0),
                )}
              </div>
              {(financialSummary.consultationFeesTotalPaisa ?? 0) > 0 && (
                <div className="text-[10px] text-slate-500 font-mono">
                  +{formatBdt(financialSummary.consultationFeesTotalPaisa ?? 0)} Consult
                </div>
              )}
            </div>
            <div className="p-2.5 bg-slate-50 rounded-lg border border-slate-200">
              <div className="text-[11px] text-slate-500">Verified Paid</div>
              <div className="font-mono font-bold text-sm tabular-nums text-emerald-700">
                {formatBdt(financialSummary.verifiedPaymentsTotalPaisa)}
              </div>
            </div>
            <div className="p-2.5 bg-slate-50 rounded-lg border border-slate-200">
              <div className="text-[11px] text-slate-500">Verified Refunds</div>
              <div className="font-mono font-bold text-sm tabular-nums text-amber-700">
                {formatBdt(financialSummary.verifiedRefundsTotalPaisa)}
              </div>
            </div>
            <div className="p-2.5 bg-slate-50 rounded-lg border border-slate-200">
              <div className="text-[11px] text-slate-500">Remaining Due</div>
              <div className="font-mono font-bold text-sm tabular-nums text-[#DC2626]">
                {formatBdt(financialSummary.remainingBalancePaisa)}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Patient 360 Navigation */}
      <div className="flex flex-wrap gap-1 p-1 bg-slate-200/70 rounded-lg w-fit no-print">
        {(
          [
            ['overview', 'Overview & History'],
            ['eecp', `EECP (${data.treatments.length})`],
            ['detox', `Detox (${detoxEnrollments.length})`],
            ['diet', `Diet Cards (${dietCards.length})`],
            ['consultations', `Consultations & Appts (${data.appointments.length})`],
            ...(showFinancials ? ([['financials', `Financials (${data.payments.length})`]] as const) : []),
            ...(showAudit ? ([['activity', `Activity (${data.activityHistory.length})`]] as const) : []),
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              tab === key ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-3 text-xs">
            <h3 className="font-display text-sm font-bold text-slate-900">Medical &amp; Personal Record</h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className="text-slate-500">Address</div>
                <div className="font-medium text-slate-900">{patient.address}</div>
              </div>
              <div>
                <div className="text-slate-500">Emergency Contact</div>
                <div className="font-medium text-slate-900">{patient.emergencyContact}</div>
              </div>
              <div>
                <div className="text-slate-500">Existing Conditions</div>
                <div className="font-medium text-slate-900">{patient.existingConditions || 'None'}</div>
              </div>
              <div>
                <div className="text-slate-500">Allergies</div>
                <div className="font-medium text-slate-900">{patient.allergies || 'None reported'}</div>
              </div>
            </div>
            <div>
              <div className="text-slate-500">Current Medications</div>
              <div className="font-medium text-slate-900">{patient.currentMedications || 'None recorded'}</div>
            </div>
            <div>
              <div className="text-slate-500">Medical History</div>
              <div className="font-medium text-slate-900">{patient.medicalHistory || 'None recorded'}</div>
            </div>
          </div>

          <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5">
            <h3 className="font-display text-sm font-bold text-slate-900 mb-3">
              Doctor Notes &amp; Patient Status
            </h3>
            {notesError && (
              <div role="alert" className="mb-3 bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                {notesError}
              </div>
            )}
            <form onSubmit={handleSaveNotes} className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Patient Status</label>
                <select
                  disabled={!can('patients.edit')}
                  value={statusDraft}
                  onChange={(e) => setStatusDraft(e.target.value as Patient['status'])}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="Active">Active</option>
                  <option value="Treatment Completed">Treatment Completed</option>
                  <option value="On Hold">On Hold</option>
                  <option value="Discontinued">Discontinued</option>
                  <option value="Archived" disabled={!can('patients.archive')}>Archived</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Clinical Notes</label>
                <textarea
                  rows={4}
                  disabled={!can('patients.edit')}
                  value={notesDraft}
                  onChange={(e) => setNotesDraft(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              {can('patients.edit') && (
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#DC2626] text-white font-semibold rounded-lg"
                >
                  <Save className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Save Clinical Record</span>
                </button>
              )}
            </form>
          </div>
        </div>
      )}

      {tab === 'eecp' && (
        <div className="space-y-4">
          {data.treatments.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-6 text-xs text-slate-500">
              No EECP treatment packages enrolled for this patient.
            </div>
          ) : (
            data.treatments.map((t) => {
              const progress = formatEecpProgressText(t);
              const linkedEnrollment = eecpEnrollments.find(
                (se) => se.legacyTreatmentId === t.id || se.id === t.serviceEnrollmentId,
              );
              return (
                <div key={t.id} className="bg-white border border-slate-200 rounded-xl p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <div>
                      <span className="font-mono font-bold text-sm text-slate-900">{t.treatmentCode}</span>
                      <span className="text-xs text-slate-500 ml-2">
                        Started {t.startDate} · Protocol v{t.protocolVersion ?? 2} ({progress.target}-session) · Doctor:{' '}
                        {t.assignedDoctorName ?? 'Unassigned'}
                      </span>
                      {showFinancials && linkedEnrollment && (
                        <div className="text-[11px] text-slate-500 mt-1">
                          Payment Deadline: <strong className="font-mono">{linkedEnrollment.paymentDeadlineStatus.deadlineDate}</strong>
                          {linkedEnrollment.paymentDeadlineStatus.isOverdue && (
                            <span className="text-[#DC2626] font-semibold ml-1.5">
                              (Overdue · Due {formatBdt(linkedEnrollment.paymentDeadlineStatus.remainingBalancePaisa)})
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="font-mono text-sm font-bold text-[#DC2626] tabular-nums">
                      {progress.label} Sessions · {t.status}
                    </div>
                  </div>
                  <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden mb-4">
                    <div className="bg-[#DC2626] h-full" style={{ width: `${progress.pct}%` }} />
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                          <th className="py-2 px-2">Session #</th>
                          <th className="py-2 px-2">Date &amp; Time</th>
                          <th className="py-2 px-2">Machine</th>
                          <th className="py-2 px-2">Pre / Post BP</th>
                          <th className="py-2 px-2">Pre / Post Pulse</th>
                          <th className="py-2 px-2">D/S Ratio</th>
                          <th className="py-2 px-2">Operator</th>
                          <th className="py-2 px-2">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {data.sessions
                          .filter((s) => s.treatmentId === t.id)
                          .map((s) => (
                            <tr key={s.id}>
                              <td className="py-2 px-2 font-mono font-semibold">
                                #{s.sessionNumber}/{progress.target}
                              </td>
                              <td className="py-2 px-2 tabular-nums">
                                {s.sessionDate} {s.startTime}
                              </td>
                              <td className="py-2 px-2">{s.machineName}</td>
                              <td className="py-2 px-2 font-mono">
                                {s.preBp || '—'} / {s.postBp || '—'}
                              </td>
                              <td className="py-2 px-2 font-mono tabular-nums">
                                {s.prePulse ?? '—'} / {s.postPulse ?? '—'}
                              </td>
                              <td className="py-2 px-2 font-mono">{s.dsRatio || '—'}</td>
                              <td className="py-2 px-2">{s.operatorName ?? '—'}</td>
                              <td className="py-2 px-2 font-medium">{s.status}</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {tab === 'detox' && (
        <div className="space-y-4">
          {detoxEnrollments.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-6 flex items-center justify-between text-xs text-slate-500">
              <span>No Detox Medicine enrollments for this patient yet.</span>
              <Link to="/detox" className="text-[#DC2626] font-semibold hover:underline">
                Open Detox Medicine
              </Link>
            </div>
          ) : (
            detoxEnrollments.map((enr) => {
              const target = enr.targetSessions ?? 20;
              const pct = Math.min(100, Math.round((enr.completedSessionsCount / target) * 100));
              const enrSessions = detoxSessions.filter((ds) => ds.enrollmentId === enr.id);
              return (
                <div key={enr.id} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-mono font-bold text-sm text-slate-900">{enr.enrollmentCode}</span>
                      <span className="text-xs text-slate-500 ml-2">
                        Started {enr.startDate} · Doctor: {enr.assignedDoctorName ?? 'Unassigned'} · Deadline:{' '}
                        <span className="font-mono">{enr.paymentDeadlineStatus.deadlineDate}</span>
                      </span>
                    </div>
                    <div className="font-mono text-sm font-bold text-teal-700 tabular-nums">
                      {enr.completedSessionsCount}/{target} Sessions · {enr.status}
                    </div>
                  </div>
                  <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
                    <div className="bg-teal-600 h-full" style={{ width: `${pct}%` }} />
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                          <th className="py-2 px-2">Session #</th>
                          <th className="py-2 px-2">Date &amp; Slot</th>
                          <th className="py-2 px-2">Cabin</th>
                          <th className="py-2 px-2">Regimen &amp; Vitals</th>
                          <th className="py-2 px-2">Staff</th>
                          <th className="py-2 px-2">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {enrSessions.map((ds) => (
                          <tr key={ds.id}>
                            <td className="py-2 px-2 font-mono font-semibold">
                              #{ds.sessionNumber}/{target}
                            </td>
                            <td className="py-2 px-2 tabular-nums">
                              {ds.sessionDate} {ds.startTime}–{ds.endTime}
                            </td>
                            <td className="py-2 px-2">{ds.cabinNumber ?? '—'}</td>
                            <td className="py-2 px-2">
                              <div>{ds.detoxRegimen || '—'}</div>
                              {ds.vitalsNotes && <div className="text-[11px] text-slate-500">{ds.vitalsNotes}</div>}
                            </td>
                            <td className="py-2 px-2">{ds.staffName ?? ds.doctorName ?? '—'}</td>
                            <td className="py-2 px-2 font-medium">{ds.status}</td>
                          </tr>
                        ))}
                        {enrSessions.length === 0 && (
                          <tr>
                            <td colSpan={6} className="py-4 text-center text-slate-500">
                              No detox sessions logged for this enrollment yet.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {tab === 'diet' && (
        <div className="space-y-4">
          {dietCards.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-6 flex items-center justify-between text-xs text-slate-500">
              <span>No Diet Card created for this patient yet.</span>
              <Link to="/diet-cards" className="text-[#DC2626] font-semibold hover:underline">
                Open Diet Cards
              </Link>
            </div>
          ) : (
            dietCards.map((dc) => {
              const cardLogs = dietDailyLogs.filter((l) => l.dietCardId === dc.id);
              return (
                <div key={dc.id} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="font-mono text-xs text-slate-500">
                        {dc.cardCode} · Start {dc.startDate}
                        {dc.reviewDate ? ` · Review ${dc.reviewDate}` : ''}
                      </div>
                      <h3 className="font-display text-sm font-bold text-slate-900 mt-0.5">{dc.title}</h3>
                      <div className="text-xs text-slate-600">
                        Clinician: <strong>{dc.assignedDoctorName ?? 'Assigned Clinician'}</strong> · Status:{' '}
                        <strong>{dc.status}</strong>
                      </div>
                    </div>
                    <Link
                      to="/diet-cards"
                      className="text-xs font-semibold text-[#DC2626] hover:underline no-print"
                    >
                      Manage in Diet Card Console
                    </Link>
                  </div>

                  {(dc.dietaryRestrictions || dc.clinicalGoals) && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-slate-50 p-3 rounded-lg border border-slate-200">
                      <div>
                        <span className="text-slate-500">Dietary Restrictions: </span>
                        <span className="text-slate-900 font-medium">{dc.dietaryRestrictions || '—'}</span>
                      </div>
                      <div>
                        <span className="text-slate-500">Clinical Goals: </span>
                        <span className="text-slate-900 font-medium">{dc.clinicalGoals || '—'}</span>
                      </div>
                    </div>
                  )}

                  <div>
                    <div className="text-xs font-semibold text-slate-700 mb-2">
                      Daily Adherence Logs ({cardLogs.length})
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                            <th className="py-2 px-2">Date</th>
                            <th className="py-2 px-2">Adherence</th>
                            <th className="py-2 px-2">Weight</th>
                            <th className="py-2 px-2">BP</th>
                            <th className="py-2 px-2">Notes</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {cardLogs.map((log) => (
                            <tr key={log.id}>
                              <td className="py-2 px-2 font-mono">{log.logDate}</td>
                              <td className="py-2 px-2">
                                <span
                                  className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-semibold ${getDietAdherenceBadgeClasses(log.adherenceStatus)}`}
                                >
                                  {DIET_ADHERENCE_LABELS[log.adherenceStatus]}
                                </span>
                              </td>
                              <td className="py-2 px-2 font-mono tabular-nums">
                                {log.weightKgTenths ? `${(log.weightKgTenths / 10).toFixed(1)} kg` : '—'}
                              </td>
                              <td className="py-2 px-2 font-mono">{log.bpReading || '—'}</td>
                              <td className="py-2 px-2 text-slate-600">
                                {log.symptomsNotes || log.notes || '—'}
                              </td>
                            </tr>
                          ))}
                          {cardLogs.length === 0 && (
                            <tr>
                              <td colSpan={5} className="py-4 text-center text-slate-500">
                                No daily logs recorded on this Diet Card yet.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {tab === 'consultations' && (
        <div className="space-y-4">
          {/* Consultation Fee Entitlement Banner */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div>
              <div className="font-display text-sm font-bold text-slate-900">
                Doctor Consultation Fee Eligibility (As of Today)
              </div>
              <div className="text-slate-600 mt-0.5">
                {data.consultationEntitlement.isFreeFirstMonth
                  ? `Eligible for Free First Month (৳0) through ${data.consultationEntitlement.freeWindowEndDate ?? 'first consultation completion'}.`
                  : `Renewal fee period applies (${formatBdt(data.consultationEntitlement.consultationFeePaisa)} per consultation; initial free month ended ${data.consultationEntitlement.freeWindowEndDate}).`}
              </div>
            </div>
            <span
              className={`px-2.5 py-1 rounded border font-semibold ${
                data.consultationEntitlement.isFreeFirstMonth
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : 'bg-amber-50 text-amber-800 border-amber-200'
              }`}
            >
              {data.consultationEntitlement.feePolicyApplied}
            </span>
          </div>

          {consultations.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 font-display text-sm font-bold text-slate-900">
                Doctor Consultations &amp; Fee Billing
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <th className="py-2.5 px-3">Code</th>
                      <th className="py-2.5 px-3">Date</th>
                      <th className="py-2.5 px-3">Doctor</th>
                      <th className="py-2.5 px-3">Policy</th>
                      {showFinancials && (
                        <>
                          <th className="py-2.5 px-3 text-right">Fee</th>
                          <th className="py-2.5 px-3 text-right">Paid</th>
                          <th className="py-2.5 px-3 text-right">Due</th>
                        </>
                      )}
                      <th className="py-2.5 px-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {consultations.map((c) => (
                      <tr key={c.id}>
                        <td className="py-2.5 px-3 font-mono font-semibold">{c.appointmentCode}</td>
                        <td className="py-2.5 px-3 tabular-nums">
                          {c.appointmentDate} {c.startTime}
                        </td>
                        <td className="py-2.5 px-3">{c.doctorName ?? 'Assigned Doctor'}</td>
                        <td className="py-2.5 px-3">
                          {c.feeWaived ? 'Fee Waived' : c.feePolicyApplied ?? 'Not Applicable'}
                        </td>
                        {showFinancials && (
                          <>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                              {c.consultationFeePaisa !== null ? formatBdt(c.consultationFeePaisa ?? 0) : '—'}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-700">
                              {c.verifiedPaymentsPaisa !== null ? formatBdt(c.verifiedPaymentsPaisa) : '—'}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#DC2626]">
                              {c.remainingBalancePaisa !== null ? formatBdt(c.remainingBalancePaisa) : '—'}
                            </td>
                          </>
                        )}
                        <td className="py-2.5 px-3 font-medium">{c.status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 font-display text-sm font-bold text-slate-900">
              All Clinic Appointments
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <th className="py-2.5 px-3">Code</th>
                    <th className="py-2.5 px-3">Date &amp; Slot</th>
                    <th className="py-2.5 px-3">Type</th>
                    <th className="py-2.5 px-3">Resource / Cabin</th>
                    <th className="py-2.5 px-3">Doctor / Staff</th>
                    <th className="py-2.5 px-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.appointments.map((a) => (
                    <tr key={a.id}>
                      <td className="py-2.5 px-3 font-mono">{a.appointmentCode}</td>
                      <td className="py-2.5 px-3 tabular-nums">
                        {a.appointmentDate} {a.startTime}–{a.endTime}
                      </td>
                      <td className="py-2.5 px-3">{a.appointmentType}</td>
                      <td className="py-2.5 px-3">
                        {a.machineName || (a.cabinNumber ? `Cabin ${a.cabinNumber}` : '—')}
                      </td>
                      <td className="py-2.5 px-3">{a.doctorName ?? a.staffName ?? '—'}</td>
                      <td className="py-2.5 px-3 font-medium">{a.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'financials' && showFinancials && (
        <div className="space-y-4">
          {/* Service Enrollments & 45-Day Payment Deadlines */}
          {serviceEnrollments.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
              <div className="font-display text-sm font-bold text-slate-900">
                Service Balances &amp; 45-Day Payment Deadlines
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {serviceEnrollments.map((se) => {
                  const dl = se.paymentDeadlineStatus;
                  return (
                    <div
                      key={se.id}
                      className={`p-3.5 rounded-xl border text-xs space-y-2 ${
                        dl.isOverdue
                          ? 'bg-red-50/40 border-red-200'
                          : 'bg-slate-50/60 border-slate-200'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono font-bold text-slate-900">{se.enrollmentCode}</span>
                            <span
                              className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${getServiceBadgeClasses(se.serviceType)}`}
                            >
                              {SERVICE_TYPE_LABELS[se.serviceType]}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {formatEnrollmentTargetLabel(se)} · Start {se.startDate}
                          </div>
                        </div>
                        <div className="text-right font-mono tabular-nums">
                          <div className="font-bold text-slate-900">{formatBdt(se.netPackagePaisa)}</div>
                          <div className="text-[11px] text-[#DC2626]">
                            Due: {formatBdt(se.remainingBalancePaisa ?? 0)}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/80">
                        <div>
                          <div className="text-slate-600">
                            Deadline: <strong className="font-mono">{dl.deadlineDate}</strong>
                            {dl.isExtended && (
                              <span className="text-[11px] text-indigo-700 ml-1">
                                (Extended from {dl.originalDeadlineDate})
                              </span>
                            )}
                          </div>
                          <div
                            className={`text-[11px] font-semibold ${
                              dl.remainingBalancePaisa <= 0
                                ? 'text-emerald-700'
                                : dl.isOverdue
                                  ? 'text-[#DC2626]'
                                  : 'text-slate-600'
                            }`}
                          >
                            {dl.remainingBalancePaisa <= 0
                              ? 'Paid in full'
                              : dl.isOverdue
                                ? `${Math.abs(dl.daysRemaining)} days overdue`
                                : `${dl.daysRemaining} days remaining`}
                          </div>
                        </div>

                        {canExtendDeadline && (se.remainingBalancePaisa ?? 0) > 0 && (
                          <button
                            type="button"
                            onClick={() => openExtendModal(se)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 bg-white hover:bg-slate-50 rounded-md font-semibold text-slate-800 no-print"
                          >
                            <CalendarClock className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Extend Deadline</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-slate-200 font-display text-sm font-bold text-slate-900">
              Payments Ledger
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <th className="py-2 px-3">Receipt #</th>
                    <th className="py-2 px-3">Service</th>
                    <th className="py-2 px-3">Date</th>
                    <th className="py-2 px-3">Method &amp; Provider</th>
                    <th className="py-2 px-3">External TrxID</th>
                    <th className="py-2 px-3 text-right">Amount</th>
                    <th className="py-2 px-3">Verification</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.payments.map((p) => (
                    <tr key={p.id}>
                      <td className="py-2 px-3 font-mono font-semibold">{p.receiptNumber}</td>
                      <td className="py-2 px-3">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-semibold ${getServiceBadgeClasses(p.serviceType ?? 'EECP')}`}
                        >
                          {SERVICE_TYPE_LABELS[p.serviceType ?? 'EECP']}
                        </span>
                      </td>
                      <td className="py-2 px-3 tabular-nums">{p.paymentDatetime.replace('T', ' ')}</td>
                      <td className="py-2 px-3">
                        {p.paymentMethod}
                        {p.providerSnapshot ? ` (${p.providerSnapshot.providerName})` : ''}
                      </td>
                      <td className="py-2 px-3 font-mono">{p.externalTrxId}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold">
                        {formatBdt(p.amountPaisa)}
                      </td>
                      <td className="py-2 px-3 font-medium">{p.verificationStatus}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="font-display text-sm font-bold text-slate-900 mb-2">Installment Schedule</div>
              {data.installments.length === 0 ? (
                <p className="text-xs text-slate-500">No installments scheduled.</p>
              ) : (
                <div className="divide-y divide-slate-100 text-xs">
                  {data.installments.map((ins) => (
                    <div key={ins.id} className="py-2 flex justify-between">
                      <span>
                        Inst #{ins.installmentNumber} · Due {ins.dueDate}
                      </span>
                      <span className="font-mono tabular-nums">
                        {formatBdt(ins.amountPaisa)} · <strong>{ins.status}</strong>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="font-display text-sm font-bold text-slate-900 mb-2">Refund Records</div>
              {data.refunds.length === 0 ? (
                <p className="text-xs text-slate-500">No refunds recorded.</p>
              ) : (
                <div className="divide-y divide-slate-100 text-xs">
                  {data.refunds.map((r) => (
                    <div key={r.id} className="py-2">
                      <div className="flex justify-between font-semibold">
                        <span>
                          {r.refundCode} · {SERVICE_TYPE_LABELS[r.serviceType ?? 'EECP']} · {r.refundDate}
                        </span>
                        <span className="font-mono tabular-nums">{formatBdt(r.amountPaisa)}</span>
                      </div>
                      <div className="text-slate-500">
                        {r.reason} · {r.verificationStatus}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {tab === 'activity' && (
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <h3 className="font-display text-sm font-bold text-slate-900 mb-3">Audit Activity History</h3>
          {data.activityHistory.length === 0 ? (
            <p className="text-xs text-slate-500">No audit events recorded for this patient yet.</p>
          ) : (
            <div className="divide-y divide-slate-100 text-xs">
              {data.activityHistory.map((a) => (
                <div key={a.id} className="py-2.5">
                  <div className="font-semibold text-slate-900">{a.description}</div>
                  <div className="text-slate-500">
                    {a.timestamp.slice(0, 19).replace('T', ' ')} · {a.userName} ({a.userRole})
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Extend Payment Deadline Modal */}
      {extendTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 no-print">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-xl p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">
                Extend Payment Deadline — {extendTarget.enrollmentCode}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setExtendTarget(null);
                  setModalError('');
                }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-slate-600">
              Current deadline: <strong className="font-mono">{extendTarget.paymentDeadlineStatus.deadlineDate}</strong> ·
              Remaining due: <strong className="font-mono">{formatBdt(extendTarget.remainingBalancePaisa ?? 0)}</strong>
            </p>
            <form onSubmit={handleExtendDeadline} className="space-y-3">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              <div>
                <label className="block font-semibold text-slate-700 mb-1">New Deadline Date *</label>
                <input
                  type="date"
                  required
                  value={extendDate}
                  onChange={(e) => setExtendDate(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Extension Reason *</label>
                <textarea
                  rows={3}
                  required
                  minLength={5}
                  value={extendReason}
                  onChange={(e) => setExtendReason(e.target.value)}
                  placeholder="Authorized reason for extending the 45-day payment deadline..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setExtendTarget(null);
                    setModalError('');
                  }}
                  className="px-4 py-2 border border-slate-300 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-[#DC2626] text-white rounded-lg font-semibold"
                >
                  Save Extension
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showEditModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 no-print">
          <div className="bg-white rounded-2xl max-w-xl w-full border border-slate-200 shadow-xl overflow-hidden max-h-[92vh] overflow-y-auto">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">
                Edit Patient Record — {patient.patientCode}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setShowEditModal(false);
                  setModalError('');
                }}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveDemographics} className="p-5 space-y-3 text-xs">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Full Name *</label>
                  <input
                    required
                    value={editForm.fullName}
                    onChange={(e) => setEditForm((f) => ({ ...f, fullName: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Phone *</label>
                  <input
                    required
                    value={editForm.phone}
                    onChange={(e) => setEditForm((f) => ({ ...f, phone: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Age *</label>
                  <input
                    type="number"
                    min={1}
                    max={120}
                    required
                    value={editForm.age}
                    onChange={(e) => setEditForm((f) => ({ ...f, age: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Gender *</label>
                  <select
                    value={editForm.gender}
                    onChange={(e) =>
                      setEditForm((f) => ({ ...f, gender: e.target.value as Patient['gender'] }))
                    }
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="Male">Male</option>
                    <option value="Female">Female</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Area / Thana *</label>
                  <input
                    required
                    value={editForm.areaThana}
                    onChange={(e) => setEditForm((f) => ({ ...f, areaThana: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Address *</label>
                  <input
                    required
                    value={editForm.address}
                    onChange={(e) => setEditForm((f) => ({ ...f, address: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Emergency Contact *</label>
                  <input
                    required
                    value={editForm.emergencyContact}
                    onChange={(e) => setEditForm((f) => ({ ...f, emergencyContact: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Assigned Doctor</label>
                <select
                  value={editForm.assignedDoctorId}
                  onChange={(e) => setEditForm((f) => ({ ...f, assignedDoctorId: e.target.value }))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Unassigned</option>
                  {doctorOptions.map((doc) => (
                    <option key={doc.id} value={doc.id}>
                      {doc.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Existing Conditions</label>
                  <input
                    value={editForm.existingConditions}
                    onChange={(e) => setEditForm((f) => ({ ...f, existingConditions: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Allergies</label>
                  <input
                    value={editForm.allergies}
                    onChange={(e) => setEditForm((f) => ({ ...f, allergies: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Current Medications</label>
                <input
                  value={editForm.currentMedications}
                  onChange={(e) => setEditForm((f) => ({ ...f, currentMedications: e.target.value }))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Medical History</label>
                <textarea
                  rows={2}
                  value={editForm.medicalHistory}
                  onChange={(e) => setEditForm((f) => ({ ...f, medicalHistory: e.target.value }))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowEditModal(false);
                    setModalError('');
                  }}
                  className="px-4 py-2 border border-slate-300 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-[#DC2626] text-white rounded-lg font-semibold"
                >
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
