import { useEffect, useState, type FormEvent } from 'react';
import { Edit3, Eye, Plus, Stethoscope, Trash2, Wallet, X } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { formatBdt } from '../shared/money.ts';
import type { Appointment, AuditLog, Cabin, Doctor, DoctorStatus } from '../shared/types.ts';

interface DoctorsPayload {
  doctors: Doctor[];
  cabins: Cabin[];
}

export function DoctorsPage({ defaultTab = 'directory' }: { defaultTab?: 'directory' | 'fees' }) {
  const { can } = useAuth();
  const canManageDoctors = can('doctors.manage');
  const canManageFees = can('doctors.fees.manage');
  const [tab, setTab] = useState<'directory' | 'fees'>(defaultTab);
  const [data, setData] = useState<DoctorsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [feedback, setFeedback] = useState('');

  const [showModal, setShowModal] = useState(false);
  const [editingDoc, setEditingDoc] = useState<Doctor | null>(null);
  const [drawerDoc, setDrawerDoc] = useState<Doctor | null>(null);
  const [drawerAppointments, setDrawerAppointments] = useState<Appointment[]>([]);
  const [drawerAudits, setDrawerAudits] = useState<AuditLog[]>([]);

  const [form, setForm] = useState({
    name: '',
    phone: '',
    specialization: 'Preventive Cardiology & EECP',
    qualification: 'MBBS, MD (Cardiology)',
    bmdcNumber: '',
    workingDays: 'Sat–Thu',
    workingHours: '10:00–17:00',
    consultationFeeBdt: '1500',
    renewalFeeBdt: '1000',
    availability: 'Available' as Doctor['availability'],
    defaultCabinId: '',
    status: 'Active' as DoctorStatus,
    notes: '',
  });

  useEffect(() => {
    setTab(defaultTab);
  }, [defaultTab]);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<DoctorsPayload>('/api/doctors');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load doctors.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const openNewModal = () => {
    setEditingDoc(null);
    setModalError('');
    setForm({
      name: '',
      phone: '',
      specialization: 'Preventive Cardiology & EECP',
      qualification: 'MBBS, MD (Cardiology)',
      bmdcNumber: '',
      workingDays: 'Sat–Thu',
      workingHours: '10:00–17:00',
      consultationFeeBdt: '1500',
      renewalFeeBdt: '1000',
      availability: 'Available',
      defaultCabinId: data?.cabins.find((c) => c.cabinType === 'Consultation')?.id ?? '',
      status: 'Active',
      notes: '',
    });
    setShowModal(true);
  };

  const openEditModal = (doc: Doctor) => {
    setEditingDoc(doc);
    setModalError('');
    setForm({
      name: doc.name,
      phone: doc.phone,
      specialization: doc.specialization,
      qualification: doc.qualification ?? '',
      bmdcNumber: doc.bmdcNumber ?? '',
      workingDays: doc.workingDays ?? '',
      workingHours: doc.workingHours ?? '',
      consultationFeeBdt: String(Math.round(doc.consultationFeePaisa / 100)),
      renewalFeeBdt: String(Math.round(doc.renewalFeePaisa / 100)),
      availability: doc.availability,
      defaultCabinId: doc.defaultCabinId ?? '',
      status: doc.status,
      notes: doc.notes,
    });
    setShowModal(true);
  };

  const openDrawer = async (doc: Doctor) => {
    setDrawerDoc(doc);
    setDrawerAppointments([]);
    setDrawerAudits([]);
    if (can('appointments.view')) {
      try {
        const res = await apiFetch<{ appointments: Appointment[] }>('/api/appointments');
        setDrawerAppointments(
          res.appointments.filter(
            (a) => a.doctorRecordId === doc.id || (doc.legacyStaffId && a.doctorId === doc.legacyStaffId),
          ),
        );
      } catch {
        // Non-blocking supplementary detail
      }
    }
    if (can('audit.view')) {
      try {
        const res = await apiFetch<{ logs: AuditLog[] }>('/api/audit-logs?module=Doctors');
        setDrawerAudits(res.logs.filter((l) => l.recordId === doc.id));
      } catch {
        // Non-blocking supplementary detail
      }
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setModalError('');
    setFeedback('');
    try {
      const payload = {
        ...form,
        consultationFeeBdt: Number(form.consultationFeeBdt),
        renewalFeeBdt: Number(form.renewalFeeBdt),
        defaultCabinId: form.defaultCabinId || null,
      };
      if (editingDoc) {
        await apiFetch(`/api/doctors/${editingDoc.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setFeedback(`Updated doctor profile & fee schedule for ${form.name}.`);
      } else {
        const res = await apiFetch<{ doctor: Doctor }>('/api/doctors', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setFeedback(`Added doctor ${res.doctor.name} (${res.doctor.doctorCode}).`);
      }
      setShowModal(false);
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to save doctor.');
    }
  };

  const handleDeactivateOrDelete = async (doc: Doctor) => {
    setError('');
    setFeedback('');
    try {
      const res = await apiFetch<{ deleted?: boolean; deactivated?: boolean }>(`/api/doctors/${doc.id}`, {
        method: 'DELETE',
      });
      setFeedback(
        res.deactivated
          ? `Doctor ${doc.name} is linked to historical records and has been set to Inactive.`
          : `Removed doctor ${doc.name}.`,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to remove doctor.');
    }
  };

  if (loading && !data) {
    return <div className="p-8 text-sm text-slate-500">Loading doctors catalog...</div>;
  }

  const doctors = data?.doctors ?? [];
  const cabinMap = new Map((data?.cabins ?? []).map((c) => [c.id, c]));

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

      {/* Header & Tabs */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex rounded-lg border border-slate-200 p-0.5 bg-slate-50 text-xs">
            <button
              type="button"
              onClick={() => setTab('directory')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-semibold ${
                tab === 'directory' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              <Stethoscope className="w-3.5 h-3.5" />
              <span>Doctors Directory ({doctors.length})</span>
            </button>
            {canManageFees && (
              <button
                type="button"
                onClick={() => setTab('fees')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-semibold ${
                  tab === 'fees' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                <Wallet className="w-3.5 h-3.5" />
                <span>Consultation &amp; Renewal Fees</span>
              </button>
            )}
          </div>
          {!canManageDoctors && !canManageFees && (
            <span className="text-xs text-slate-500">
              Read-only view · Requires doctors.manage permission to add doctors or doctors.fees.manage to update fees
            </span>
          )}
        </div>

        {canManageDoctors && (
          <button
            type="button"
            onClick={openNewModal}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg text-xs font-semibold"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>Add Doctor</span>
          </button>
        )}
      </div>

      {/* Doctors Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-3 px-4 font-semibold">Code &amp; Doctor</th>
                <th className="py-3 px-4 font-semibold">Specialization &amp; BMDC</th>
                <th className="py-3 px-4 font-semibold">Schedule &amp; Cabin</th>
                <th className="py-3 px-4 font-semibold text-right">Base Fee</th>
                <th className="py-3 px-4 font-semibold text-right">Renewal Fee (After 1 Mo)</th>
                <th className="py-3 px-4 font-semibold">Status</th>
                <th className="py-3 px-4 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {doctors.map((doc) => {
                const cabin = doc.defaultCabinId ? cabinMap.get(doc.defaultCabinId) : null;
                return (
                  <tr key={doc.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-900">{doc.name}</div>
                      <div className="text-[11px] font-mono text-slate-500">
                        {doc.doctorCode} · {doc.phone}
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="text-slate-800">{doc.specialization}</div>
                      <div className="text-[11px] text-slate-500">
                        {doc.qualification} {doc.bmdcNumber ? `· BMDC ${doc.bmdcNumber}` : ''}
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="text-slate-800">
                        {doc.workingDays} · {doc.workingHours}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {cabin ? `${cabin.cabinNumber} (${cabin.cabinName})` : 'No fixed cabin'} · {doc.availability}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-800">
                      {formatBdt(doc.consultationFeePaisa)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono font-bold tabular-nums text-slate-900">
                      {formatBdt(doc.renewalFeePaisa)}
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`font-semibold ${
                          doc.status === 'Active' ? 'text-emerald-700' : 'text-slate-500'
                        }`}
                      >
                        {doc.status}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void openDrawer(doc)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded text-slate-700 hover:bg-slate-50 font-medium"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Details</span>
                        </button>
                        {canManageDoctors && (
                          <>
                            <button
                              type="button"
                              onClick={() => openEditModal(doc)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded text-slate-700 hover:bg-slate-50 font-medium"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              <span>{tab === 'fees' ? 'Update Fee' : 'Edit'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeactivateOrDelete(doc)}
                              className="inline-flex items-center gap-1 px-2 py-1 border border-red-200 text-[#DC2626] rounded hover:bg-red-50"
                              title="Remove or deactivate doctor"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {doctors.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-slate-500">
                    No doctors configured yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {tab === 'fees' && canManageFees && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 text-xs space-y-2">
          <h3 className="font-display text-sm font-bold text-slate-900">
            Consultation Policy Enforcement Summary
          </h3>
          <p className="text-slate-600">
            Doctor consultations booked within <strong>1 calendar month</strong> of a patient&apos;s first clinical anchor date
            (first consultation or registration date) are billed at <strong>৳0 (Free First Month)</strong>. Subsequent
            appointments automatically apply the selected doctor&apos;s current <strong>Renewal Fee</strong> snapshot so
            historical consultation charges never mutate retroactively.
          </p>
        </section>
      )}

      {/* Doctor Detail Drawer */}
      {drawerDoc && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
          <div className="bg-white w-full max-w-lg h-full border-l border-slate-200 shadow-2xl overflow-y-auto p-5 space-y-5 text-xs">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <div className="font-mono text-[11px] text-slate-500">{drawerDoc.doctorCode}</div>
                <h3 className="font-display text-base font-bold text-slate-900">{drawerDoc.name}</h3>
              </div>
              <button type="button" onClick={() => setDrawerDoc(null)} className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 bg-slate-50 p-3.5 rounded-xl border border-slate-200">
              <div>
                <div className="text-slate-500">Specialization</div>
                <div className="font-semibold text-slate-900">{drawerDoc.specialization}</div>
              </div>
              <div>
                <div className="text-slate-500">Qualification / BMDC</div>
                <div className="font-semibold text-slate-900">
                  {drawerDoc.qualification} {drawerDoc.bmdcNumber ? `(${drawerDoc.bmdcNumber})` : ''}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Base Consultation Fee</div>
                <div className="font-mono font-bold text-slate-900">{formatBdt(drawerDoc.consultationFeePaisa)}</div>
              </div>
              <div>
                <div className="text-slate-500">Renewal Fee (After 1 Mo)</div>
                <div className="font-mono font-bold text-[#DC2626]">{formatBdt(drawerDoc.renewalFeePaisa)}</div>
              </div>
            </div>

            <div>
              <h4 className="font-display text-sm font-bold text-slate-900 mb-2">
                Assigned Appointments ({drawerAppointments.length})
              </h4>
              {drawerAppointments.length === 0 ? (
                <p className="text-slate-500">No appointments assigned to this doctor.</p>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                  {drawerAppointments.slice(0, 10).map((a) => (
                    <div key={a.id} className="p-2.5 flex justify-between gap-2">
                      <div>
                        <div className="font-semibold text-slate-900">{a.patientName}</div>
                        <div className="text-slate-500">
                          {a.appointmentDate} {a.startTime} · {a.appointmentType}
                        </div>
                      </div>
                      <span className="font-medium text-slate-700">{a.status}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {can('audit.view') && (
              <div>
                <h4 className="font-display text-sm font-bold text-slate-900 mb-2">
                  Fee &amp; Profile Audit History ({drawerAudits.length})
                </h4>
                {drawerAudits.length === 0 ? (
                  <p className="text-slate-500">No doctor audit events recorded yet.</p>
                ) : (
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                    {drawerAudits.slice(0, 12).map((l) => (
                      <div key={l.id} className="p-2.5">
                        <div className="font-semibold text-slate-900">{l.description}</div>
                        <div className="text-slate-500">
                          {l.timestamp.slice(0, 19).replace('T', ' ')} · {l.userName}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Add / Edit Doctor Modal */}
      {showModal && canManageDoctors && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full border border-slate-200 shadow-xl overflow-hidden max-h-[92vh] overflow-y-auto">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">
                {editingDoc ? `Edit Doctor — ${editingDoc.doctorCode}` : 'Add Clinic Doctor'}
              </h3>
              <button type="button" onClick={() => setShowModal(false)} className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSubmit} className="p-5 space-y-3 text-xs">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Full Name *</label>
                  <input required value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Phone *</label>
                  <input required value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} placeholder="017XXXXXXXX" className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono" />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Specialization *</label>
                  <input required value={form.specialization} onChange={(e) => setForm((f) => ({ ...f, specialization: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Qualification</label>
                  <input value={form.qualification} onChange={(e) => setForm((f) => ({ ...f, qualification: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">BMDC Number</label>
                  <input value={form.bmdcNumber} onChange={(e) => setForm((f) => ({ ...f, bmdcNumber: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Working Days</label>
                  <input value={form.workingDays} onChange={(e) => setForm((f) => ({ ...f, workingDays: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Working Hours</label>
                  <input value={form.workingHours} onChange={(e) => setForm((f) => ({ ...f, workingHours: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Base Consultation Fee (BDT) *</label>
                  <input type="number" min={0} required value={form.consultationFeeBdt} onChange={(e) => setForm((f) => ({ ...f, consultationFeeBdt: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono tabular-nums" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Renewal Fee After 1 Month (BDT) *</label>
                  <input type="number" min={0} required value={form.renewalFeeBdt} onChange={(e) => setForm((f) => ({ ...f, renewalFeeBdt: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono tabular-nums" />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Default Cabin</label>
                  <select value={form.defaultCabinId} onChange={(e) => setForm((f) => ({ ...f, defaultCabinId: e.target.value }))} className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white">
                    <option value="">None</option>
                    {(data?.cabins ?? []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.cabinNumber} ({c.cabinName})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Availability</label>
                  <select value={form.availability} onChange={(e) => setForm((f) => ({ ...f, availability: e.target.value as Doctor['availability'] }))} className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white">
                    <option value="Available">Available</option>
                    <option value="On Leave">On Leave</option>
                    <option value="Unavailable">Unavailable</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Status</label>
                  <select value={form.status} onChange={(e) => setForm((f) => ({ ...f, status: e.target.value as DoctorStatus }))} className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white">
                    <option value="Active">Active</option>
                    <option value="Inactive">Inactive</option>
                  </select>
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowModal(false)} className="px-4 py-2 border border-slate-300 rounded-lg">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg font-semibold">
                  {editingDoc ? 'Save Doctor Updates' : 'Create Doctor'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
