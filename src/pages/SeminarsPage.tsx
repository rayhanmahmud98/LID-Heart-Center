import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Download, Edit3, Plus, Search, UserCheck, UsersRound, X } from 'lucide-react';
import { apiFetch, downloadCsv } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { getDhakaDateIso } from '../shared/date.ts';
import type {
  LeadStatus,
  Seminar,
  SeminarLeadActivity,
  SeminarRegistration,
  StaffProfile,
} from '../shared/types.ts';

interface SeminarSummary extends Seminar {
  totalRegistrations: number;
  attendedCount: number;
  convertedCount: number;
}

interface SeminarsPayload {
  seminars: SeminarSummary[];
  registrations: SeminarRegistration[];
  activities: SeminarLeadActivity[];
  staff: StaffProfile[];
}

const LEAD_STATUSES: LeadStatus[] = [
  'New Lead',
  'Contacted',
  'Follow-up Required',
  'Consultation Booked',
  'Converted to Patient',
  'Not Interested',
];

export function SeminarsPage() {
  const { can } = useAuth();
  const [data, setData] = useState<SeminarsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [feedback, setFeedback] = useState('');

  const [selectedSeminarId, setSelectedSeminarId] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [search, setSearch] = useState('');

  const [showNewSeminar, setShowNewSeminar] = useState(false);
  const [editingSeminar, setEditingSeminar] = useState<SeminarSummary | null>(null);
  const [showNewReg, setShowNewReg] = useState(false);
  const [activeLead, setActiveLead] = useState<SeminarRegistration | null>(null);
  const [convertLeadTarget, setConvertLeadTarget] = useState<SeminarRegistration | null>(null);

  const [semForm, setSemForm] = useState({
    title: '',
    date: getDhakaDateIso(),
    time: '10:30 AM',
    venue: 'LID Heart Center Seminar Hall, Chattogram',
    speaker: 'Dr. Mahmudul Hasan',
    organizer: 'Farzana Yasmin',
    status: 'Upcoming' as Seminar['status'],
    description: '',
  });

  const [regForm, setRegForm] = useState({
    seminarId: '',
    fullName: '',
    phone: '',
    age: '55',
    gender: 'Male',
    areaThana: 'Panchlaish',
    reportedHeartCondition: '',
    attendanceStatus: 'Registered',
    registrationSource: 'Seminar Desk',
    leadStatus: 'New Lead',
    followUpDate: '',
    followUpNotes: '',
    assignedStaffId: '',
  });

  const [leadUpdateForm, setLeadUpdateForm] = useState({
    fullName: '',
    phone: '',
    age: '55',
    gender: 'Male',
    areaThana: '',
    reportedHeartCondition: '',
    attendanceStatus: 'Attended',
    leadStatus: 'Contacted',
    followUpDate: '',
    followUpNotes: '',
    assignedStaffId: '',
    activityNote: '',
  });

  const [convertForm, setConvertForm] = useState({
    address: '',
    emergencyContact: '',
    assignedDoctorId: '',
    gender: 'Male',
    medicalHistory: '',
  });

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<SeminarsPayload>('/api/seminars');
      setData(res);
      if (!regForm.seminarId && res.seminars.length > 0) {
        setRegForm((prev) => ({ ...prev, seminarId: res.seminars[0].id }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load seminars.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const openNewSeminarModal = () => {
    setEditingSeminar(null);
    setModalError('');
    setSemForm({
      title: '',
      date: getDhakaDateIso(),
      time: '10:30 AM',
      venue: 'LID Heart Center Seminar Hall, Chattogram',
      speaker: 'Dr. Mahmudul Hasan',
      organizer: 'Farzana Yasmin',
      status: 'Upcoming',
      description: '',
    });
    setShowNewSeminar(true);
  };

  const openEditSeminarModal = (sem: SeminarSummary) => {
    setEditingSeminar(sem);
    setModalError('');
    setSemForm({
      title: sem.title,
      date: sem.date,
      time: sem.time,
      venue: sem.venue,
      speaker: sem.speaker,
      organizer: sem.organizer,
      status: sem.status,
      description: sem.description,
    });
    setShowNewSeminar(true);
  };

  const handleCancelSeminar = async (sem: SeminarSummary) => {
    setError('');
    try {
      await apiFetch(`/api/seminars/${sem.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'Cancelled' }),
      });
      setFeedback(`Cancelled seminar ${sem.seminarCode}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to cancel seminar.');
    }
  };

  const handleCreateSeminar = async (e: FormEvent) => {
    e.preventDefault();
    setModalError('');
    try {
      if (editingSeminar) {
        await apiFetch(`/api/seminars/${editingSeminar.id}`, {
          method: 'PATCH',
          body: JSON.stringify(semForm),
        });
        setFeedback(`Updated seminar ${editingSeminar.seminarCode}.`);
      } else {
        await apiFetch('/api/seminars', {
          method: 'POST',
          body: JSON.stringify(semForm),
        });
        setFeedback('Seminar created successfully.');
      }
      setShowNewSeminar(false);
      setEditingSeminar(null);
      setSemForm({ ...semForm, title: '', description: '' });
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to save seminar.');
    }
  };

  const handleCreateRegistration = async (e: FormEvent) => {
    e.preventDefault();
    setModalError('');
    try {
      await apiFetch('/api/seminars/registrations', {
        method: 'POST',
        body: JSON.stringify({
          ...regForm,
          age: Number(regForm.age),
          followUpDate: regForm.followUpDate || null,
          assignedStaffId: regForm.assignedStaffId || null,
        }),
      });
      setShowNewReg(false);
      setFeedback('Attendee registered successfully.');
      setRegForm({
        ...regForm,
        fullName: '',
        phone: '',
        reportedHeartCondition: '',
        followUpNotes: '',
      });
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to register attendee.');
    }
  };

  const openLeadDrawer = (lead: SeminarRegistration) => {
    setModalError('');
    setActiveLead(lead);
    setLeadUpdateForm({
      fullName: lead.fullName,
      phone: lead.phone,
      age: String(lead.age),
      gender: lead.gender,
      areaThana: lead.areaThana,
      reportedHeartCondition: lead.reportedHeartCondition,
      attendanceStatus: lead.attendanceStatus,
      leadStatus: lead.leadStatus,
      followUpDate: lead.followUpDate ?? '',
      followUpNotes: lead.followUpNotes,
      assignedStaffId: lead.assignedStaffId ?? '',
      activityNote: '',
    });
  };

  const handleUpdateLead = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeLead) return;
    setModalError('');
    try {
      const payload: Record<string, unknown> = {
        attendanceStatus: leadUpdateForm.attendanceStatus,
        leadStatus: leadUpdateForm.leadStatus,
        followUpDate: leadUpdateForm.followUpDate || null,
        followUpNotes: leadUpdateForm.followUpNotes,
        assignedStaffId: leadUpdateForm.assignedStaffId || null,
        activityNote: leadUpdateForm.activityNote,
      };
      if (!activeLead.convertedPatientId) {
        payload.fullName = leadUpdateForm.fullName;
        payload.phone = leadUpdateForm.phone;
        payload.age = Number(leadUpdateForm.age);
        payload.gender = leadUpdateForm.gender;
        payload.areaThana = leadUpdateForm.areaThana;
        payload.reportedHeartCondition = leadUpdateForm.reportedHeartCondition;
      }
      await apiFetch(`/api/seminars/registrations/${activeLead.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setActiveLead(null);
      setFeedback('Lead follow-up updated.');
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to update lead.');
    }
  };

  const openConvertModal = (lead: SeminarRegistration) => {
    setModalError('');
    setConvertLeadTarget(lead);
    setConvertForm({
      address: `${lead.areaThana}, Chattogram`,
      emergencyContact: '',
      assignedDoctorId: '',
      gender:
        lead.gender === 'Male' || lead.gender === 'Female' || lead.gender === 'Other'
          ? lead.gender
          : 'Male',
      medicalHistory: lead.reportedHeartCondition,
    });
  };

  const handleConvertLead = async (e: FormEvent) => {
    e.preventDefault();
    if (!convertLeadTarget) return;
    setModalError('');
    try {
      const res = await apiFetch<{ patient: { patientCode: string; fullName: string } }>(
        `/api/seminars/registrations/${convertLeadTarget.id}/convert`,
        {
          method: 'POST',
          body: JSON.stringify({
            ...convertForm,
            assignedDoctorId: convertForm.assignedDoctorId || null,
          }),
        },
      );
      setConvertLeadTarget(null);
      setFeedback(`Lead converted to Patient ${res.patient.patientCode} (${res.patient.fullName}).`);
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Lead conversion failed.');
    }
  };

  const filteredLeads = (data?.registrations ?? []).filter((r) => {
    if (selectedSeminarId !== 'ALL' && r.seminarId !== selectedSeminarId) return false;
    if (statusFilter !== 'ALL' && r.leadStatus !== statusFilter) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      r.fullName.toLowerCase().includes(q) ||
      r.phone.toLowerCase().includes(q) ||
      r.registrationCode.toLowerCase().includes(q) ||
      r.areaThana.toLowerCase().includes(q)
    );
  });

  const handleExportCsv = () => {
    downloadCsv(
      'lid-heart-seminar-leads.csv',
      [
        'Reg ID',
        'Name',
        'Phone',
        'Age',
        'Area/Thana',
        'Reported Condition',
        'Attendance',
        'Lead Status',
        'Follow-up Date',
        'Assigned Staff',
        'Converted Patient ID',
      ],
      filteredLeads.map((r) => [
        r.registrationCode,
        r.fullName,
        r.phone,
        r.age,
        r.areaThana,
        r.reportedHeartCondition,
        r.attendanceStatus,
        r.leadStatus,
        r.followUpDate ?? '',
        r.assignedStaffName ?? '',
        r.convertedPatientId ?? '',
      ]),
    );
  };

  const doctors = (data?.staff ?? []).filter(
    (s) =>
      s.department.toLowerCase().includes('cardiology') ||
      s.designation.toLowerCase().includes('cardiologist'),
  );

  return (
    <div className="space-y-6">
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

      {/* Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-slate-600">
          {data?.seminars.length ?? 0} Seminars · {data?.registrations.length ?? 0} Total Registrations
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Export CSV</span>
          </button>
          {can('seminars.manage') && (
            <>
              <button
                type="button"
                onClick={() => { setModalError(''); setShowNewReg(true); }}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-300 text-slate-900 rounded-lg hover:bg-slate-50"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Register Attendee</span>
              </button>
              <button
                type="button"
                onClick={openNewSeminarModal}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#DC2626] text-white rounded-lg hover:bg-red-700"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>New Seminar</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Seminar-wise Reports Cards */}
      <section aria-label="Seminars">
        <h2 className="font-display text-sm font-bold text-slate-900 mb-3">
          Seminars &amp; Outreach Events
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {(data?.seminars ?? []).map((sem) => (
            <div
              key={sem.id}
              className={`bg-white border rounded-xl p-4 transition-colors ${
                selectedSeminarId === sem.id ? 'border-[#DC2626]' : 'border-slate-200'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="text-xs font-mono text-slate-500">{sem.seminarCode}</div>
                <span className="text-xs font-semibold text-slate-700">{sem.status}</span>
              </div>
              <h3 className="mt-1 font-display text-sm font-bold text-slate-900 leading-snug">
                {sem.title}
              </h3>
              <div className="mt-2 text-xs text-slate-600 space-y-0.5">
                <div>
                  {sem.date} · {sem.time}
                </div>
                <div className="truncate">{sem.venue}</div>
                <div>Speaker: {sem.speaker}</div>
              </div>
              <div className="mt-3 pt-3 border-t border-slate-100 flex items-center justify-between gap-2 text-xs">
                <span className="text-slate-600 tabular-nums">
                  {sem.totalRegistrations} Reg · {sem.attendedCount} Attended ·{' '}
                  <strong className="text-emerald-700">{sem.convertedCount} Converted</strong>
                </span>
                <div className="flex items-center gap-2.5 shrink-0">
                  {can('seminars.manage') && (
                    <>
                      <button
                        type="button"
                        onClick={() => openEditSeminarModal(sem)}
                        className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900 font-medium"
                      >
                        <Edit3 className="w-3 h-3" aria-hidden="true" />
                        <span>Edit</span>
                      </button>
                      {sem.status !== 'Cancelled' && sem.status !== 'Completed' && (
                        <button
                          type="button"
                          onClick={() => void handleCancelSeminar(sem)}
                          className="text-slate-500 hover:text-[#DC2626] font-medium"
                        >
                          Cancel
                        </button>
                      )}
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedSeminarId(selectedSeminarId === sem.id ? 'ALL' : sem.id)
                    }
                    className="font-semibold text-[#DC2626] hover:underline"
                  >
                    {selectedSeminarId === sem.id ? 'Show All' : 'Filter Leads'}
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Lead CRM Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <UsersRound className="w-4 h-4 text-[#DC2626]" aria-hidden="true" />
            <h2 className="font-display text-sm font-bold text-slate-900">
              Attendee &amp; Lead CRM ({filteredLeads.length})
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" aria-hidden="true" />
              <input
                type="search"
                aria-label="Search leads"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name, phone, area..."
                className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg w-52 focus:outline-none focus:ring-2 focus:ring-[#DC2626]"
              />
            </div>

            <select
              aria-label="Filter by lead status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
            >
              <option value="ALL">All Lead Statuses</option>
              {LEAD_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>
        </div>

        {loading ? (
          <div className="p-6 text-xs text-slate-500">Loading leads...</div>
        ) : filteredLeads.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No seminar registrations match the selected filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <th className="py-2.5 px-3 font-semibold">Reg ID</th>
                  <th className="py-2.5 px-3 font-semibold">Attendee</th>
                  <th className="py-2.5 px-3 font-semibold">Area / Thana</th>
                  <th className="py-2.5 px-3 font-semibold">Heart Condition</th>
                  <th className="py-2.5 px-3 font-semibold">Attendance</th>
                  <th className="py-2.5 px-3 font-semibold">Lead Status</th>
                  <th className="py-2.5 px-3 font-semibold">Follow-up</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredLeads.map((lead) => (
                  <tr key={lead.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-3 font-mono text-slate-600 whitespace-nowrap">
                      {lead.registrationCode}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-slate-900">{lead.fullName}</div>
                      <div className="text-slate-500 tabular-nums">
                        {lead.phone} · {lead.age}y · {lead.gender}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-slate-700">{lead.areaThana}</td>
                    <td className="py-2.5 px-3 text-slate-600 max-w-xs truncate">
                      {lead.reportedHeartCondition || 'Not specified'}
                    </td>
                    <td className="py-2.5 px-3 text-slate-700">{lead.attendanceStatus}</td>
                    <td className="py-2.5 px-3 font-medium">
                      <span
                        className={
                          lead.leadStatus === 'Converted to Patient'
                            ? 'text-emerald-700'
                            : lead.leadStatus === 'Not Interested'
                              ? 'text-slate-400'
                              : lead.leadStatus === 'Follow-up Required'
                                ? 'text-amber-700'
                                : 'text-slate-800'
                        }
                      >
                        {lead.leadStatus}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                      {lead.followUpDate ?? '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap space-x-2">
                      {can('seminars.manage') && (
                        <button
                          type="button"
                          onClick={() => openLeadDrawer(lead)}
                          className="text-slate-700 hover:text-slate-900 font-medium underline"
                        >
                          Follow-up
                        </button>
                      )}
                      {lead.convertedPatientId ? (
                        <Link
                          to={`/patients/${lead.convertedPatientId}`}
                          className="inline-flex items-center gap-1 text-emerald-700 font-semibold hover:underline"
                        >
                          <UserCheck className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>View Patient</span>
                        </Link>
                      ) : (
                        can('leads.convert') && (
                          <button
                            type="button"
                            onClick={() => openConvertModal(lead)}
                            className="text-[#DC2626] font-semibold hover:underline"
                          >
                            Convert to Patient
                          </button>
                        )
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* New Seminar Modal */}
      {showNewSeminar && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-lg w-full p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-display text-base font-bold text-slate-900">
                {editingSeminar ? `Edit ${editingSeminar.seminarCode}` : 'Create New Seminar'}
              </h3>
              <button type="button" onClick={() => { setShowNewSeminar(false); setEditingSeminar(null); setModalError(''); }} aria-label="Close modal">
                <X className="w-5 h-5 text-slate-500" />
              </button>
            </div>
            <form onSubmit={handleCreateSeminar} className="space-y-3 text-xs">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              <div>
                <label className="block font-medium text-slate-700 mb-1">Seminar Title</label>
                <input
                  required
                  value={semForm.title}
                  onChange={(e) => setSemForm({ ...semForm, title: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Date</label>
                  <input
                    type="date"
                    required
                    value={semForm.date}
                    onChange={(e) => setSemForm({ ...semForm, date: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Time</label>
                  <input
                    required
                    value={semForm.time}
                    onChange={(e) => setSemForm({ ...semForm, time: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Venue</label>
                <input
                  required
                  value={semForm.venue}
                  onChange={(e) => setSemForm({ ...semForm, venue: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Speaker</label>
                  <input
                    required
                    value={semForm.speaker}
                    onChange={(e) => setSemForm({ ...semForm, speaker: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Organizer</label>
                  <input
                    required
                    value={semForm.organizer}
                    onChange={(e) => setSemForm({ ...semForm, organizer: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Status</label>
                  <select
                    value={semForm.status}
                    onChange={(e) => setSemForm({ ...semForm, status: e.target.value as Seminar['status'] })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="Upcoming">Upcoming</option>
                    <option value="Ongoing">Ongoing</option>
                    <option value="Completed">Completed</option>
                    <option value="Cancelled">Cancelled</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Description</label>
                  <input
                    value={semForm.description}
                    onChange={(e) => setSemForm({ ...semForm, description: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => { setShowNewSeminar(false); setEditingSeminar(null); setModalError(''); }}
                  className="px-4 py-2 border border-slate-300 rounded-lg"
                >
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-[#DC2626] text-white font-semibold rounded-lg">
                  {editingSeminar ? 'Update Seminar' : 'Save Seminar'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* New Attendee Registration Modal */}
      {showNewReg && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-lg w-full p-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-display text-base font-bold text-slate-900">Register Seminar Attendee</h3>
              <button type="button" onClick={() => { setShowNewReg(false); setModalError(''); }} aria-label="Close modal">
                <X className="w-5 h-5 text-slate-500" />
              </button>
            </div>
            <form onSubmit={handleCreateRegistration} className="space-y-3 text-xs">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              <div>
                <label className="block font-medium text-slate-700 mb-1">Seminar</label>
                <select
                  required
                  value={regForm.seminarId}
                  onChange={(e) => setRegForm({ ...regForm, seminarId: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  {(data?.seminars ?? []).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.seminarCode} — {s.title}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Full Name</label>
                  <input
                    required
                    value={regForm.fullName}
                    onChange={(e) => setRegForm({ ...regForm, fullName: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Phone (01XXXXXXXXX)</label>
                  <input
                    required
                    value={regForm.phone}
                    onChange={(e) => setRegForm({ ...regForm, phone: e.target.value })}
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
                    min={12}
                    max={115}
                    value={regForm.age}
                    onChange={(e) => setRegForm({ ...regForm, age: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Gender</label>
                  <select
                    value={regForm.gender}
                    onChange={(e) => setRegForm({ ...regForm, gender: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="Male">Male</option>
                    <option value="Female">Female</option>
                    <option value="Other">Other</option>
                    <option value="Not Collected">Not Collected</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Area / Thana</label>
                  <input
                    required
                    value={regForm.areaThana}
                    onChange={(e) => setRegForm({ ...regForm, areaThana: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Reported Heart Condition</label>
                <input
                  value={regForm.reportedHeartCondition}
                  onChange={(e) =>
                    setRegForm({ ...regForm, reportedHeartCondition: e.target.value })
                  }
                  placeholder="e.g., Chronic stable angina, Hypertension"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Source</label>
                  <input
                    required
                    value={regForm.registrationSource}
                    onChange={(e) =>
                      setRegForm({ ...regForm, registrationSource: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Follow-up Date</label>
                  <input
                    type="date"
                    value={regForm.followUpDate}
                    onChange={(e) => setRegForm({ ...regForm, followUpDate: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => { setShowNewReg(false); setModalError(''); }}
                  className="px-4 py-2 border border-slate-300 rounded-lg"
                >
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-[#DC2626] text-white font-semibold rounded-lg">
                  Save Registration
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Lead Follow-up Modal */}
      {activeLead && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-lg w-full p-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-3">
              <div>
                <h3 className="font-display text-base font-bold text-slate-900">
                  {activeLead.fullName} ({activeLead.registrationCode})
                </h3>
                <p className="text-xs text-slate-500">
                  {activeLead.phone} · {activeLead.areaThana}
                </p>
              </div>
              <button type="button" onClick={() => { setActiveLead(null); setModalError(''); }} aria-label="Close modal">
                <X className="w-5 h-5 text-slate-500" />
              </button>
            </div>

            <form onSubmit={handleUpdateLead} className="space-y-3 text-xs">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              {!activeLead.convertedPatientId && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-2.5">
                  <div className="text-[11px] font-bold text-slate-700">Attendee Details</div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Full Name</label>
                      <input
                        required
                        value={leadUpdateForm.fullName}
                        onChange={(e) => setLeadUpdateForm({ ...leadUpdateForm, fullName: e.target.value })}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Phone</label>
                      <input
                        required
                        value={leadUpdateForm.phone}
                        onChange={(e) => setLeadUpdateForm({ ...leadUpdateForm, phone: e.target.value })}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white font-mono"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Age</label>
                      <input
                        type="number"
                        required
                        min={12}
                        max={115}
                        value={leadUpdateForm.age}
                        onChange={(e) => setLeadUpdateForm({ ...leadUpdateForm, age: e.target.value })}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Gender</label>
                      <select
                        value={leadUpdateForm.gender}
                        onChange={(e) => setLeadUpdateForm({ ...leadUpdateForm, gender: e.target.value })}
                        className="w-full px-2 py-1.5 border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="Male">Male</option>
                        <option value="Female">Female</option>
                        <option value="Other">Other</option>
                        <option value="Not Collected">Not Collected</option>
                      </select>
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Area / Thana</label>
                      <input
                        required
                        value={leadUpdateForm.areaThana}
                        onChange={(e) => setLeadUpdateForm({ ...leadUpdateForm, areaThana: e.target.value })}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Reported Heart Condition</label>
                    <input
                      value={leadUpdateForm.reportedHeartCondition}
                      onChange={(e) => setLeadUpdateForm({ ...leadUpdateForm, reportedHeartCondition: e.target.value })}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                    />
                  </div>
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Attendance</label>
                  <select
                    value={leadUpdateForm.attendanceStatus}
                    onChange={(e) =>
                      setLeadUpdateForm({ ...leadUpdateForm, attendanceStatus: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="Registered">Registered</option>
                    <option value="Attended">Attended</option>
                    <option value="Absent">Absent</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Lead Status</label>
                  <select
                    value={leadUpdateForm.leadStatus}
                    disabled={Boolean(activeLead.convertedPatientId)}
                    onChange={(e) =>
                      setLeadUpdateForm({ ...leadUpdateForm, leadStatus: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white disabled:bg-slate-100"
                  >
                    {LEAD_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Next Follow-up Date</label>
                  <input
                    type="date"
                    value={leadUpdateForm.followUpDate}
                    onChange={(e) =>
                      setLeadUpdateForm({ ...leadUpdateForm, followUpDate: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Assigned Staff</label>
                  <select
                    value={leadUpdateForm.assignedStaffId}
                    onChange={(e) =>
                      setLeadUpdateForm({ ...leadUpdateForm, assignedStaffId: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Unassigned</option>
                    {(data?.staff ?? []).map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Follow-up Notes</label>
                <textarea
                  rows={2}
                  value={leadUpdateForm.followUpNotes}
                  onChange={(e) =>
                    setLeadUpdateForm({ ...leadUpdateForm, followUpNotes: e.target.value })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Activity Log Entry (Optional)</label>
                <input
                  type="text"
                  value={leadUpdateForm.activityNote}
                  onChange={(e) =>
                    setLeadUpdateForm({ ...leadUpdateForm, activityNote: e.target.value })
                  }
                  placeholder="e.g. Called spouse, confirmed consultation for Sunday 11 AM"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => { setActiveLead(null); setModalError(''); }}
                  className="px-4 py-2 border border-slate-300 rounded-lg"
                >
                  Close
                </button>
                <button type="submit" className="px-4 py-2 bg-[#DC2626] text-white font-semibold rounded-lg">
                  Save Follow-up
                </button>
              </div>
            </form>

            <div className="mt-5 pt-4 border-t border-slate-200">
              <div className="text-xs font-bold text-slate-900 mb-2">Lead Activity History</div>
              <div className="space-y-2 max-h-40 overflow-y-auto">
                {(data?.activities ?? [])
                  .filter((a) => a.registrationId === activeLead.id)
                  .map((act) => (
                    <div key={act.id} className="text-xs p-2 bg-slate-50 rounded border border-slate-200">
                      <div className="font-semibold text-slate-900">{act.action}</div>
                      <div className="text-slate-600">{act.notes}</div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {act.staffName} · {act.createdAt.slice(0, 16).replace('T', ' ')}
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Convert Lead to Patient Modal */}
      {convertLeadTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-lg w-full p-6">
            <div className="flex items-center justify-between mb-3">
              <div>
                <h3 className="font-display text-base font-bold text-slate-900">
                  Convert Seminar Lead to Patient
                </h3>
                <p className="text-xs text-slate-500">
                  {convertLeadTarget.fullName} ({convertLeadTarget.phone}) · Preserves {convertLeadTarget.registrationCode}
                </p>
              </div>
              <button type="button" onClick={() => { setConvertLeadTarget(null); setModalError(''); }} aria-label="Close modal">
                <X className="w-5 h-5 text-slate-500" />
              </button>
            </div>
            <form onSubmit={handleConvertLead} className="space-y-3 text-xs">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              <div>
                <label className="block font-medium text-slate-700 mb-1">Full Address (Chattogram)</label>
                <input
                  required
                  value={convertForm.address}
                  onChange={(e) => setConvertForm({ ...convertForm, address: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Emergency Contact</label>
                  <input
                    required
                    value={convertForm.emergencyContact}
                    onChange={(e) =>
                      setConvertForm({ ...convertForm, emergencyContact: e.target.value })
                    }
                    placeholder="018XXXXXXXX (Son/Spouse)"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Gender</label>
                  <select
                    value={convertForm.gender}
                    onChange={(e) => setConvertForm({ ...convertForm, gender: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="Male">Male</option>
                    <option value="Female">Female</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Assign Cardiologist</label>
                <select
                  value={convertForm.assignedDoctorId}
                  onChange={(e) =>
                    setConvertForm({ ...convertForm, assignedDoctorId: e.target.value })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Select later</option>
                  {doctors.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} ({d.designation})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Medical History</label>
                <textarea
                  rows={2}
                  value={convertForm.medicalHistory}
                  onChange={(e) =>
                    setConvertForm({ ...convertForm, medicalHistory: e.target.value })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => { setConvertLeadTarget(null); setModalError(''); }}
                  className="px-4 py-2 border border-slate-300 rounded-lg"
                >
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-[#DC2626] text-white font-semibold rounded-lg">
                  Confirm Conversion
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
