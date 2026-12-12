import { useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Edit3, Printer, Save, X } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { formatBdt } from '../shared/money.ts';
import type {
  Appointment,
  AuditLog,
  EecpSession,
  EecpTreatment,
  InstallmentPlan,
  Patient,
  Payment,
  Refund,
  SeminarRegistration,
  StaffProfile,
} from '../shared/types.ts';

interface ProfilePayload {
  patient: Patient;
  doctors?: StaffProfile[];
  sourceLead: SeminarRegistration | null;
  treatments: EecpTreatment[];
  sessions: EecpSession[];
  appointments: Appointment[];
  payments: Payment[];
  installments: InstallmentPlan[];
  refunds: Refund[];
  financialSummary: {
    netPackageTotalPaisa: number;
    verifiedPaymentsTotalPaisa: number;
    pendingPaymentsTotalPaisa: number;
    verifiedRefundsTotalPaisa: number;
    remainingBalancePaisa: number;
  };
  activityHistory: AuditLog[];
}

export function PatientProfilePage() {
  const { id } = useParams<{ id: string }>();
  const { can } = useAuth();
  const [data, setData] = useState<ProfilePayload | null>(null);
  const [tab, setTab] = useState<'overview' | 'eecp' | 'appointments' | 'financials' | 'activity'>('overview');
  const [notesDraft, setNotesDraft] = useState('');
  const [statusDraft, setStatusDraft] = useState<Patient['status']>('Active');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notesError, setNotesError] = useState('');
  const [modalError, setModalError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [showEditModal, setShowEditModal] = useState(false);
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
      assignedDoctorId: p.assignedDoctorId ?? '',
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

  if (loading && !data) return <div className="text-xs text-slate-500 p-6">Loading patient profile...</div>;
  if (!data) {
    return (
      <div className="bg-white border border-red-200 rounded-xl p-6 text-xs text-red-800">
        {loadError || 'Patient not found.'}
      </div>
    );
  }

  const { patient, financialSummary } = data;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 no-print">
        <Link to="/patients" className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 hover:text-[#DC2626]">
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
          {can('patients.manage') && (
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
          {data.sourceLead && (
            <div className="mt-1 text-xs text-slate-500">
              Converted from Seminar Lead {data.sourceLead.registrationCode}
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-right">
          <div className="p-2.5 bg-slate-50 rounded-lg border border-slate-200">
            <div className="text-[11px] text-slate-500">Net Package</div>
            <div className="font-mono font-bold text-sm tabular-nums text-slate-900">
              {formatBdt(financialSummary.netPackageTotalPaisa)}
            </div>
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
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-1 p-1 bg-slate-200/70 rounded-lg w-fit">
        {(
          [
            ['overview', 'Personal & Medical History'],
            ['eecp', `EECP Treatments (${data.treatments.length})`],
            ['appointments', `Appointments (${data.appointments.length})`],
            ['financials', `Payments, Installments & Refunds (${data.payments.length})`],
            ['activity', `Activity History (${data.activityHistory.length})`],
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
                  disabled={!can('patients.manage')}
                  value={statusDraft}
                  onChange={(e) => setStatusDraft(e.target.value as Patient['status'])}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="Active">Active</option>
                  <option value="Treatment Completed">Treatment Completed</option>
                  <option value="On Hold">On Hold</option>
                  <option value="Discontinued">Discontinued</option>
                  <option value="Archived">Archived</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Clinical Notes</label>
                <textarea
                  rows={4}
                  disabled={!can('patients.manage')}
                  value={notesDraft}
                  onChange={(e) => setNotesDraft(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              {can('patients.manage') && (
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
          {data.treatments.map((t) => (
            <div key={t.id} className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div>
                  <span className="font-mono font-bold text-sm text-slate-900">{t.treatmentCode}</span>
                  <span className="text-xs text-slate-500 ml-2">
                    Started {t.startDate} · Doctor: {t.assignedDoctorName ?? 'Unassigned'}
                  </span>
                </div>
                <div className="font-mono text-sm font-bold text-[#DC2626] tabular-nums">
                  {t.completedSessionsCount}/35 Sessions · {t.status}
                </div>
              </div>
              <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden mb-4">
                <div
                  className="bg-[#DC2626] h-full"
                  style={{ width: `${Math.round((t.completedSessionsCount / 35) * 100)}%` }}
                />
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
                          <td className="py-2 px-2 font-mono font-semibold">#{s.sessionNumber}/35</td>
                          <td className="py-2 px-2 tabular-nums">
                            {s.sessionDate} {s.startTime}
                          </td>
                          <td className="py-2 px-2">{s.machineName}</td>
                          <td className="py-2 px-2 font-mono">{s.preBp || '—'} / {s.postBp || '—'}</td>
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
          ))}
        </div>
      )}

      {tab === 'appointments' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <th className="py-2.5 px-3">Code</th>
                <th className="py-2.5 px-3">Date &amp; Slot</th>
                <th className="py-2.5 px-3">Machine</th>
                <th className="py-2.5 px-3">Type</th>
                <th className="py-2.5 px-3">Staff</th>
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
                  <td className="py-2.5 px-3">{a.machineName}</td>
                  <td className="py-2.5 px-3">{a.appointmentType}</td>
                  <td className="py-2.5 px-3">{a.staffName ?? a.doctorName ?? '—'}</td>
                  <td className="py-2.5 px-3 font-medium">{a.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'financials' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-slate-200 font-display text-sm font-bold text-slate-900">
              Payments Ledger
            </div>
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <th className="py-2 px-3">Receipt #</th>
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
                        <span>{r.refundCode} · {r.refundDate}</span>
                        <span className="font-mono tabular-nums">{formatBdt(r.amountPaisa)}</span>
                      </div>
                      <div className="text-slate-500">{r.reason} · {r.verificationStatus}</div>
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
      {showEditModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-xl w-full border border-slate-200 shadow-xl overflow-hidden max-h-[92vh] overflow-y-auto">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">
                Edit Patient Record — {patient.patientCode}
              </h3>
              <button type="button" onClick={() => { setShowEditModal(false); setModalError(''); }} className="p-1 text-slate-400 hover:text-slate-700">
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
                  <input required value={editForm.fullName} onChange={(e) => setEditForm((f) => ({ ...f, fullName: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Phone *</label>
                  <input required value={editForm.phone} onChange={(e) => setEditForm((f) => ({ ...f, phone: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono" />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Age *</label>
                  <input type="number" min={1} max={120} required value={editForm.age} onChange={(e) => setEditForm((f) => ({ ...f, age: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Gender *</label>
                  <select value={editForm.gender} onChange={(e) => setEditForm((f) => ({ ...f, gender: e.target.value as Patient['gender'] }))} className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white">
                    <option value="Male">Male</option>
                    <option value="Female">Female</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Area / Thana *</label>
                  <input required value={editForm.areaThana} onChange={(e) => setEditForm((f) => ({ ...f, areaThana: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Address *</label>
                  <input required value={editForm.address} onChange={(e) => setEditForm((f) => ({ ...f, address: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Emergency Contact *</label>
                  <input required value={editForm.emergencyContact} onChange={(e) => setEditForm((f) => ({ ...f, emergencyContact: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Assigned Cardiologist</label>
                <select
                  value={editForm.assignedDoctorId}
                  onChange={(e) => setEditForm((f) => ({ ...f, assignedDoctorId: e.target.value }))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Unassigned</option>
                  {(data.doctors ?? []).map((doc) => (
                    <option key={doc.id} value={doc.id}>
                      {doc.name} ({doc.designation})
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Existing Conditions</label>
                  <input value={editForm.existingConditions} onChange={(e) => setEditForm((f) => ({ ...f, existingConditions: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Allergies</label>
                  <input value={editForm.allergies} onChange={(e) => setEditForm((f) => ({ ...f, allergies: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Current Medications</label>
                <input value={editForm.currentMedications} onChange={(e) => setEditForm((f) => ({ ...f, currentMedications: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Medical History</label>
                <textarea rows={2} value={editForm.medicalHistory} onChange={(e) => setEditForm((f) => ({ ...f, medicalHistory: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => { setShowEditModal(false); setModalError(''); }} className="px-4 py-2 border border-slate-300 rounded-lg">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-[#DC2626] text-white rounded-lg font-semibold">Save Changes</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
