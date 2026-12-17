import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Archive, Eye, Plus, Search, X } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { getServiceBadgeClasses, SERVICE_TYPE_LABELS } from '../lib/clinicUi.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { getDhakaDateIso } from '../shared/date.ts';
import { formatBdt } from '../shared/money.ts';
import type {
  Doctor,
  EecpTreatment,
  Patient,
  PatientStatus,
  ServiceType,
  StaffProfile,
} from '../shared/types.ts';

interface EnrichedPatient extends Patient {
  activeTreatment: EecpTreatment | null;
  activeServices?: ServiceType[];
  serviceEnrollmentsCount?: number;
  verifiedPaidPaisa: number | null;
  remainingBalancePaisa: number | null;
}

interface PatientsPayload {
  patients: EnrichedPatient[];
  doctors: StaffProfile[];
  doctorsCatalog?: Doctor[];
}

const PATIENT_STATUSES: PatientStatus[] = [
  'Active',
  'Treatment Completed',
  'On Hold',
  'Discontinued',
  'Archived',
];

export function PatientsPage() {
  const { can } = useAuth();
  const [data, setData] = useState<PatientsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [feedback, setFeedback] = useState('');

  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [showRegisterModal, setShowRegisterModal] = useState(false);

  const [form, setForm] = useState({
    fullName: '',
    phone: '',
    age: '58',
    gender: 'Male',
    address: '',
    areaThana: 'Panchlaish',
    emergencyContact: '',
    registrationDate: getDhakaDateIso(),
    registrationSource: 'Walk-in',
    referralSource: 'Direct Walk-in',
    assignedDoctorId: '',
    existingConditions: '',
    currentMedications: '',
    allergies: 'None reported',
    medicalHistory: '',
    clinicalNotes: '',
  });

  const load = async (q = query, st = statusFilter) => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (q) params.set('q', q);
      if (st) params.set('status', st);
      const res = await apiFetch<PatientsPayload>(`/api/patients?${params.toString()}`);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load patients.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load('', 'ALL');
  }, []);

  const handleSearch = (e: FormEvent) => {
    e.preventDefault();
    void load(query, statusFilter);
  };

  const handleRegister = async (e: FormEvent) => {
    e.preventDefault();
    setModalError('');
    try {
      const res = await apiFetch<{ patient: Patient }>('/api/patients', {
        method: 'POST',
        body: JSON.stringify({
          ...form,
          age: Number(form.age),
          assignedDoctorId: form.assignedDoctorId || null,
        }),
      });
      setShowRegisterModal(false);
      setFeedback(`Registered patient ${res.patient.fullName} (${res.patient.patientCode}).`);
      setForm({
        ...form,
        fullName: '',
        phone: '',
        address: '',
        emergencyContact: '',
        existingConditions: '',
        currentMedications: '',
        medicalHistory: '',
        clinicalNotes: '',
      });
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to register patient.');
    }
  };

  const handleArchive = async (pat: EnrichedPatient) => {
    setError('');
    try {
      await apiFetch(`/api/patients/${pat.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'Archived' }),
      });
      setFeedback(`Archived ${pat.patientCode}. Medical and financial records remain preserved.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to archive patient.');
    }
  };

  const doctorOptions =
    (data?.doctorsCatalog ?? []).filter((d) => d.status === 'Active').length > 0
      ? (data?.doctorsCatalog ?? []).filter((d) => d.status === 'Active').map((d) => ({ id: d.id, name: d.name }))
      : (data?.doctors ?? []).map((d) => ({ id: d.id, name: d.name }));

  return (
    <div className="space-y-5">
      {error && (
        <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">
          {error}
        </div>
      )}
      {feedback && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800 flex justify-between">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback('')} className="font-semibold">
            Dismiss
          </button>
        </div>
      )}

      {/* Search & Register Header */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <form onSubmit={handleSearch} className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" aria-hidden="true" />
            <input
              type="search"
              aria-label="Search patients by ID, name, or phone"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search Patient ID, Name, Phone..."
              className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg w-64 focus:outline-none focus:ring-2 focus:ring-[#DC2626]"
            />
          </div>
          <select
            aria-label="Filter by patient status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              void load(query, e.target.value);
            }}
            className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
          >
            <option value="ALL">All Statuses</option>
            {PATIENT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <button
            type="submit"
            className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800"
          >
            Search
          </button>
        </form>

        {can('patients.create') && (
          <button
            type="button"
            onClick={() => { setModalError(''); setShowRegisterModal(true); }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#DC2626] text-white rounded-lg hover:bg-red-700"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Register Patient</span>
          </button>
        )}
      </div>

      {/* Patient Directory Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-6 text-xs text-slate-500">Loading patients...</div>
        ) : (data?.patients.length ?? 0) === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">No patients found.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <th className="py-2.5 px-3 font-semibold">Patient ID</th>
                  <th className="py-2.5 px-3 font-semibold">Patient Name &amp; Contact</th>
                  <th className="py-2.5 px-3 font-semibold">Area / Thana</th>
                  <th className="py-2.5 px-3 font-semibold">Assigned Doctor</th>
                  <th className="py-2.5 px-3 font-semibold">Active Services &amp; EECP</th>
                  {can('payments.view') && (
                    <>
                      <th className="py-2.5 px-3 font-semibold text-right">Verified Paid</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Remaining Due</th>
                    </>
                  )}
                  <th className="py-2.5 px-3 font-semibold">Status</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(data?.patients ?? []).map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-3 font-mono font-semibold text-slate-900 whitespace-nowrap">
                      {p.patientCode}
                    </td>
                    <td className="py-2.5 px-3">
                      <Link
                        to={`/patients/${p.id}`}
                        className="font-semibold text-slate-900 hover:text-[#DC2626]"
                      >
                        {p.fullName}
                      </Link>
                      <div className="text-slate-500 tabular-nums">
                        {p.phone} · {p.age}y {p.gender}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-slate-700">{p.areaThana}</td>
                    <td className="py-2.5 px-3 text-slate-700">
                      {p.assignedDoctorName ?? 'Unassigned'}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex flex-wrap gap-1 mb-0.5">
                        {(p.activeServices ?? []).map((svc) => (
                          <span
                            key={svc}
                            className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${getServiceBadgeClasses(svc)}`}
                          >
                            {SERVICE_TYPE_LABELS[svc]}
                          </span>
                        ))}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500 tabular-nums">
                        {p.activeTreatment
                          ? `EECP ${p.activeTreatment.completedSessionsCount}/${p.activeTreatment.totalSessionsTarget ?? 36}`
                          : (p.activeServices?.length ?? 0) === 0
                            ? 'No Active Service'
                            : ''}
                      </div>
                    </td>
                    {can('payments.view') && (
                      <>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-700">
                          {p.verifiedPaidPaisa !== null ? formatBdt(p.verifiedPaidPaisa) : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                          {p.remainingBalancePaisa !== null ? formatBdt(p.remainingBalancePaisa) : '—'}
                        </td>
                      </>
                    )}
                    <td className="py-2.5 px-3 font-medium">
                      <span
                        className={
                          p.status === 'Treatment Completed'
                            ? 'text-emerald-700'
                            : p.status === 'Archived'
                              ? 'text-slate-400'
                              : p.status === 'On Hold'
                                ? 'text-amber-700'
                                : 'text-slate-800'
                        }
                      >
                        {p.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap space-x-2">
                      <Link
                        to={`/patients/${p.id}`}
                        className="inline-flex items-center gap-1 text-[#DC2626] font-semibold hover:underline"
                      >
                        <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>360° Profile</span>
                      </Link>
                      {can('patients.archive') && p.status !== 'Archived' && (
                        <button
                          type="button"
                          onClick={() => void handleArchive(p)}
                          className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-800"
                          title="Archive patient (preserves all medical and financial history)"
                        >
                          <Archive className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Archive</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Register Patient Modal */}
      {showRegisterModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-2xl w-full p-6 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-display text-base font-bold text-slate-900">
                Register New Patient — LID Heart Center
              </h3>
              <button type="button" onClick={() => { setShowRegisterModal(false); setModalError(''); }} aria-label="Close modal">
                <X className="w-5 h-5 text-slate-500" />
              </button>
            </div>
            <form onSubmit={handleRegister} className="space-y-3 text-xs">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Full Name</label>
                  <input
                    required
                    value={form.fullName}
                    onChange={(e) => setForm({ ...form, fullName: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Phone Number</label>
                  <input
                    required
                    value={form.phone}
                    onChange={(e) => setForm({ ...form, phone: e.target.value })}
                    placeholder="017XXXXXXXX"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Age</label>
                  <input
                    type="number"
                    required
                    min={1}
                    max={120}
                    value={form.age}
                    onChange={(e) => setForm({ ...form, age: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Gender</label>
                  <select
                    value={form.gender}
                    onChange={(e) => setForm({ ...form, gender: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="Male">Male</option>
                    <option value="Female">Female</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Area / Thana</label>
                  <input
                    required
                    value={form.areaThana}
                    onChange={(e) => setForm({ ...form, areaThana: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Address</label>
                  <input
                    required
                    value={form.address}
                    onChange={(e) => setForm({ ...form, address: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Emergency Contact</label>
                  <input
                    required
                    value={form.emergencyContact}
                    onChange={(e) => setForm({ ...form, emergencyContact: e.target.value })}
                    placeholder="018XXXXXXXX (Spouse/Son)"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Registration Date</label>
                  <input
                    type="date"
                    required
                    value={form.registrationDate}
                    onChange={(e) => setForm({ ...form, registrationDate: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Source</label>
                  <select
                    value={form.registrationSource}
                    onChange={(e) => setForm({ ...form, registrationSource: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="Walk-in">Walk-in</option>
                    <option value="Doctor Referral">Doctor Referral</option>
                    <option value="Seminar">Seminar</option>
                    <option value="Phone Inquiry">Phone Inquiry</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Assigned Doctor</label>
                  <select
                    value={form.assignedDoctorId}
                    onChange={(e) => setForm({ ...form, assignedDoctorId: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Select Doctor</option>
                    {doctorOptions.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Existing Conditions</label>
                  <input
                    value={form.existingConditions}
                    onChange={(e) => setForm({ ...form, existingConditions: e.target.value })}
                    placeholder="e.g., Chronic Angina, CAD, HTN"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Current Medications</label>
                  <input
                    value={form.currentMedications}
                    onChange={(e) => setForm({ ...form, currentMedications: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Allergies</label>
                  <input
                    value={form.allergies}
                    onChange={(e) => setForm({ ...form, allergies: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Medical History</label>
                  <input
                    value={form.medicalHistory}
                    onChange={(e) => setForm({ ...form, medicalHistory: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">Doctor Clinical Notes</label>
                <textarea
                  rows={2}
                  value={form.clinicalNotes}
                  onChange={(e) => setForm({ ...form, clinicalNotes: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => { setShowRegisterModal(false); setModalError(''); }}
                  className="px-4 py-2 border border-slate-300 rounded-lg"
                >
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-[#DC2626] text-white font-semibold rounded-lg">
                  Register Patient
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
