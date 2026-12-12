import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { CalendarClock, ChevronLeft, ChevronRight, Edit3, Plus, X } from 'lucide-react';
import { addDays, addMonths, format, startOfMonth, startOfWeek, endOfMonth, endOfWeek, eachDayOfInterval } from 'date-fns';
import { apiFetch } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { getDhakaDateIso } from '../shared/date.ts';
import type {
  Appointment,
  AppointmentStatus,
  EecpMachine,
  EecpTreatment,
  Patient,
  StaffProfile,
} from '../shared/types.ts';

interface AppointmentsPayload {
  appointments: Appointment[];
  machines: EecpMachine[];
  patients: Patient[];
  treatments: EecpTreatment[];
  staff: StaffProfile[];
  operatingHours: {
    start: string;
    end: string;
    defaultDuration: number;
  };
}

type ViewMode = 'daily' | 'weekly' | 'monthly';

const STATUS_ACTIONS: AppointmentStatus[] = [
  'Scheduled',
  'Confirmed',
  'In Progress',
  'Completed',
  'Cancelled',
  'No Show',
];

export function AppointmentsPage() {
  const { can } = useAuth();
  const [data, setData] = useState<AppointmentsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [feedback, setFeedback] = useState('');

  const [viewMode, setViewMode] = useState<ViewMode>('daily');
  const [selectedDate, setSelectedDate] = useState(getDhakaDateIso());
  const [machineFilter, setMachineFilter] = useState('ALL');
  const [showBookModal, setShowBookModal] = useState(false);
  const [editingAppointment, setEditingAppointment] = useState<Appointment | null>(null);

  const [bookForm, setBookForm] = useState({
    patientId: '',
    treatmentId: '',
    machineId: '',
    staffId: '',
    doctorId: '',
    appointmentDate: getDhakaDateIso(),
    startTime: '11:00',
    durationMinutes: '60',
    appointmentType: 'EECP Session' as 'EECP Session' | 'Doctor Consultation' | 'Follow-up',
    notes: '',
  });

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<AppointmentsPayload>('/api/appointments');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load appointments.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const openBookModal = () => {
    const firstPatient = data?.patients[0];
    const firstTrt = data?.treatments.find((t) => t.patientId === firstPatient?.id);
    const availMachine = data?.machines.find((m) => m.status !== 'Maintenance') ?? data?.machines[0];
    const firstOperator = data?.staff.find((s) => s.designation.toLowerCase().includes('operator'));
    const firstDoc = data?.staff.find((s) => s.designation.toLowerCase().includes('cardiologist'));

    setEditingAppointment(null);
    setModalError('');
    setBookForm({
      patientId: firstPatient?.id ?? '',
      treatmentId: firstTrt?.id ?? '',
      machineId: availMachine?.id ?? '',
      staffId: firstOperator?.id ?? '',
      doctorId: firstDoc?.id ?? '',
      appointmentDate: selectedDate,
      startTime: '11:00',
      durationMinutes: String(data?.operatingHours.defaultDuration ?? 60),
      appointmentType: 'EECP Session',
      notes: '',
    });
    setShowBookModal(true);
  };

  const openEditModal = (apt: Appointment) => {
    const [sh, sm] = apt.startTime.split(':').map(Number);
    const [eh, em] = apt.endTime.split(':').map(Number);
    const diff = (eh * 60 + em) - (sh * 60 + sm);
    setEditingAppointment(apt);
    setModalError('');
    setBookForm({
      patientId: apt.patientId,
      treatmentId: apt.treatmentId ?? '',
      machineId: apt.machineId,
      staffId: apt.staffId ?? '',
      doctorId: apt.doctorId ?? '',
      appointmentDate: apt.appointmentDate,
      startTime: apt.startTime,
      durationMinutes: String(diff > 0 ? diff : 60),
      appointmentType: apt.appointmentType,
      notes: apt.notes,
    });
    setShowBookModal(true);
  };

  const handleBook = async (e: FormEvent) => {
    e.preventDefault();
    setModalError('');
    setFeedback('');
    try {
      if (editingAppointment) {
        const res = await apiFetch<{ appointment: Appointment }>(
          `/api/appointments/${editingAppointment.id}`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              appointmentDate: bookForm.appointmentDate,
              startTime: bookForm.startTime,
              durationMinutes: Number(bookForm.durationMinutes),
              machineId: bookForm.machineId,
              staffId: bookForm.staffId || null,
              doctorId: bookForm.doctorId || null,
              appointmentType: bookForm.appointmentType,
              notes: bookForm.notes,
            }),
          },
        );
        setShowBookModal(false);
        setEditingAppointment(null);
        setFeedback(
          `Rescheduled ${res.appointment.appointmentCode} (${res.appointment.appointmentDate} ${res.appointment.startTime}–${res.appointment.endTime}).`,
        );
        setSelectedDate(res.appointment.appointmentDate);
      } else {
        const res = await apiFetch<{ appointment: Appointment }>('/api/appointments', {
          method: 'POST',
          body: JSON.stringify({
            ...bookForm,
            treatmentId: bookForm.treatmentId || null,
            staffId: bookForm.staffId || null,
            doctorId: bookForm.doctorId || null,
            durationMinutes: Number(bookForm.durationMinutes),
          }),
        });
        setShowBookModal(false);
        setFeedback(
          `Booked ${res.appointment.appointmentCode} for ${res.appointment.patientName} (${res.appointment.appointmentDate} ${res.appointment.startTime}–${res.appointment.endTime}).`,
        );
        setSelectedDate(res.appointment.appointmentDate);
      }
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Scheduling conflict detected.');
    }
  };

  const handleStatusChange = async (aptId: string, status: AppointmentStatus) => {
    setError('');
    setFeedback('');
    try {
      await apiFetch(`/api/appointments/${aptId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setFeedback(`Updated appointment status to ${status}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update appointment.');
    }
  };

  const shiftDate = (delta: number) => {
    const dt = new Date(`${selectedDate}T00:00:00`);
    const next = viewMode === 'monthly' ? addMonths(dt, delta) : addDays(dt, delta);
    setSelectedDate(format(next, 'yyyy-MM-dd'));
  };

  if (loading && !data) {
    return <div className="p-8 text-sm text-slate-500">Loading clinic appointment schedule...</div>;
  }

  const allAppointments = (data?.appointments ?? []).filter(
    (a) => machineFilter === 'ALL' || a.machineId === machineFilter,
  );

  const selectedDateObj = new Date(`${selectedDate}T00:00:00`);
  const weekDays = eachDayOfInterval({
    start: startOfWeek(selectedDateObj, { weekStartsOn: 6 }), // Saturday start common in Bangladesh
    end: endOfWeek(selectedDateObj, { weekStartsOn: 6 }),
  });
  const monthDays = eachDayOfInterval({
    start: startOfWeek(startOfMonth(selectedDateObj), { weekStartsOn: 6 }),
    end: endOfWeek(endOfMonth(selectedDateObj), { weekStartsOn: 6 }),
  });

  const dailyList = allAppointments
    .filter((a) => a.appointmentDate === selectedDate)
    .sort((a, b) => a.startTime.localeCompare(b.startTime));

  const patientTreatments = (data?.treatments ?? []).filter(
    (t) => t.patientId === bookForm.patientId,
  );

  return (
    <div className="space-y-5">
      {error && (
        <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-4 py-3 rounded-xl text-sm flex items-center justify-between gap-3">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} className="text-xs font-semibold underline shrink-0">
            Dismiss
          </button>
        </div>
      )}
      {feedback && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-xl text-sm flex items-center justify-between gap-3">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback('')} className="text-xs font-semibold underline shrink-0">
            Dismiss
          </button>
        </div>
      )}

      {/* Controls Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-200 p-0.5 bg-slate-50">
            {(['daily', 'weekly', 'monthly'] as ViewMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setViewMode(mode)}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold capitalize ${
                  viewMode === mode ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                {mode}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="Previous date"
              onClick={() => shiftDate(viewMode === 'monthly' ? -1 : viewMode === 'weekly' ? -7 : -1)}
              className="p-1.5 border border-slate-200 rounded-lg hover:bg-slate-50"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg font-medium"
            />
            <button
              type="button"
              aria-label="Next date"
              onClick={() => shiftDate(viewMode === 'monthly' ? 1 : viewMode === 'weekly' ? 7 : 1)}
              className="p-1.5 border border-slate-200 rounded-lg hover:bg-slate-50"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setSelectedDate(getDhakaDateIso())}
              className="px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50"
            >
              Today
            </button>
          </div>

          <select
            value={machineFilter}
            onChange={(e) => setMachineFilter(e.target.value)}
            aria-label="Filter by EECP machine"
            className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
          >
            <option value="ALL">All EECP Machines</option>
            {(data?.machines ?? []).map((m) => (
              <option key={m.id} value={m.id}>
                {m.code} — {m.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-3">
          <span className="text-xs text-slate-500 hidden sm:inline">
            Clinic Hours: {data?.operatingHours.start}–{data?.operatingHours.end} ·{' '}
            {data?.operatingHours.defaultDuration}m slot
          </span>
          {can('appointments.manage') && (
            <button
              type="button"
              onClick={openBookModal}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg text-xs font-semibold"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Book Appointment</span>
            </button>
          )}
        </div>
      </div>

      {/* Daily View */}
      {viewMode === 'daily' && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h2 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-[#DC2626]" aria-hidden="true" />
              <span>Daily Schedule — {selectedDate} ({dailyList.length} appointments)</span>
            </h2>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2.5 px-4 font-semibold">Code</th>
                  <th className="py-2.5 px-4 font-semibold">Time Slot</th>
                  <th className="py-2.5 px-4 font-semibold">Patient</th>
                  <th className="py-2.5 px-4 font-semibold">Type</th>
                  <th className="py-2.5 px-4 font-semibold">Machine / Bed</th>
                  <th className="py-2.5 px-4 font-semibold">Assigned Staff</th>
                  <th className="py-2.5 px-4 font-semibold">Status</th>
                  {can('appointments.manage') && (
                    <th className="py-2.5 px-4 font-semibold text-right">Action</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {dailyList.map((apt) => (
                  <tr key={apt.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4 font-mono font-semibold text-slate-700">
                      {apt.appointmentCode}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-900">
                      {apt.startTime}–{apt.endTime}
                    </td>
                    <td className="py-3 px-4">
                      <Link
                        to={`/patients/${apt.patientId}`}
                        className="font-semibold text-slate-900 hover:text-[#DC2626]"
                      >
                        {apt.patientName}
                      </Link>
                      <div className="text-[11px] text-slate-500 font-mono">{apt.patientCode}</div>
                    </td>
                    <td className="py-3 px-4 text-slate-700">{apt.appointmentType}</td>
                    <td className="py-3 px-4 text-slate-700">{apt.machineName}</td>
                    <td className="py-3 px-4 text-slate-600">
                      {apt.staffName ?? apt.doctorName ?? 'Unassigned'}
                    </td>
                    <td className="py-3 px-4">
                      {can('appointments.manage') ? (
                        <select
                          aria-label={`Status for ${apt.appointmentCode}`}
                          value={apt.status}
                          onChange={(e) =>
                            void handleStatusChange(apt.id, e.target.value as AppointmentStatus)
                          }
                          className="px-2 py-1 text-xs border border-slate-300 rounded-md bg-white font-medium"
                        >
                          {STATUS_ACTIONS.map((st) => (
                            <option key={st} value={st}>
                              {st}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="font-semibold text-slate-700">{apt.status}</span>
                      )}
                    </td>
                    {can('appointments.manage') && (
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => openEditModal(apt)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded-md hover:bg-slate-50 font-medium text-slate-700"
                        >
                          <Edit3 className="w-3 h-3" aria-hidden="true" />
                          <span>Reschedule</span>
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
                {dailyList.length === 0 && (
                  <tr>
                    <td colSpan={can('appointments.manage') ? 8 : 7} className="py-10 text-center text-slate-500">
                      No appointments scheduled for {selectedDate}.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Weekly View */}
      {viewMode === 'weekly' && (
        <section className="grid grid-cols-1 md:grid-cols-7 gap-3">
          {weekDays.map((day) => {
            const iso = format(day, 'yyyy-MM-dd');
            const items = allAppointments
              .filter((a) => a.appointmentDate === iso)
              .sort((a, b) => a.startTime.localeCompare(b.startTime));
            const isSel = iso === selectedDate;
            return (
              <div
                key={iso}
                className={`bg-white border rounded-xl p-3 flex flex-col gap-2 min-h-[200px] ${
                  isSel ? 'border-[#DC2626]' : 'border-slate-200'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setSelectedDate(iso);
                    setViewMode('daily');
                  }}
                  className="text-left pb-2 border-b border-slate-100"
                >
                  <div className="text-[11px] font-semibold text-slate-500">{format(day, 'EEE')}</div>
                  <div className="text-xs font-bold text-slate-900 tabular-nums">{iso}</div>
                </button>
                <div className="space-y-1.5 flex-1">
                  {items.map((a) => (
                    <div key={a.id} className="p-2 rounded-lg bg-slate-50 border border-slate-200 text-[11px]">
                      <div className="font-mono font-bold text-slate-900">
                        {a.startTime}–{a.endTime}
                      </div>
                      <div className="font-semibold text-slate-800 truncate">{a.patientName}</div>
                      <div className="text-slate-500 truncate">{a.machineName}</div>
                      <div className="text-[10px] font-semibold text-[#DC2626] mt-0.5">{a.status}</div>
                    </div>
                  ))}
                  {items.length === 0 && (
                    <div className="text-[11px] text-slate-400 italic py-2">Open</div>
                  )}
                </div>
              </div>
            );
          })}
        </section>
      )}

      {/* Monthly View */}
      {viewMode === 'monthly' && (
        <section className="bg-white border border-slate-200 rounded-xl p-4">
          <h2 className="font-display text-sm font-bold text-slate-900 mb-3">
            {format(selectedDateObj, 'MMMM yyyy')}
          </h2>
          <div className="grid grid-cols-7 gap-2 text-xs">
            {['Sat', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map((d) => (
              <div key={d} className="text-center font-semibold text-slate-500 py-1">
                {d}
              </div>
            ))}
            {monthDays.map((day) => {
              const iso = format(day, 'yyyy-MM-dd');
              const count = allAppointments.filter((a) => a.appointmentDate === iso).length;
              const isCurrentMonth = day.getMonth() === selectedDateObj.getMonth();
              const isSel = iso === selectedDate;
              return (
                <button
                  key={iso}
                  type="button"
                  onClick={() => {
                    setSelectedDate(iso);
                    setViewMode('daily');
                  }}
                  className={`p-2 rounded-lg border text-left min-h-[72px] transition-colors ${
                    isSel
                      ? 'border-[#DC2626] bg-red-50/40'
                      : isCurrentMonth
                        ? 'border-slate-200 bg-white hover:bg-slate-50'
                        : 'border-slate-100 bg-slate-50/50 text-slate-400'
                  }`}
                >
                  <div className="font-mono font-semibold tabular-nums">{format(day, 'd')}</div>
                  {count > 0 && (
                    <div className="mt-1.5 text-[11px] font-semibold text-[#DC2626] tabular-nums">
                      {count} appt{count > 1 ? 's' : ''}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Book Appointment Modal */}
      {showBookModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full border border-slate-200 shadow-xl overflow-hidden max-h-[92vh] overflow-y-auto">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">
                {editingAppointment
                  ? `Reschedule / Edit ${editingAppointment.appointmentCode}`
                  : 'Book Clinic Appointment'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setShowBookModal(false);
                  setEditingAppointment(null);
                  setModalError('');
                }}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleBook} className="p-5 space-y-4 text-xs">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Patient *</label>
                <select
                  required
                  disabled={Boolean(editingAppointment)}
                  value={bookForm.patientId}
                  onChange={(e) => {
                    const pid = e.target.value;
                    const trt = data?.treatments.find((t) => t.patientId === pid);
                    setBookForm((f) => ({ ...f, patientId: pid, treatmentId: trt?.id ?? '' }));
                  }}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white disabled:bg-slate-100"
                >
                  <option value="">Select patient...</option>
                  {(data?.patients ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.patientCode} — {p.fullName}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Appointment Type *</label>
                  <select
                    value={bookForm.appointmentType}
                    onChange={(e) =>
                      setBookForm((f) => ({
                        ...f,
                        appointmentType: e.target.value as 'EECP Session' | 'Doctor Consultation' | 'Follow-up',
                      }))
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="EECP Session">EECP Session</option>
                    <option value="Doctor Consultation">Doctor Consultation</option>
                    <option value="Follow-up">Follow-up</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Linked EECP Package</label>
                  <select
                    disabled={Boolean(editingAppointment)}
                    value={bookForm.treatmentId}
                    onChange={(e) => setBookForm((f) => ({ ...f, treatmentId: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white disabled:bg-slate-100"
                  >
                    <option value="">None / Consultation</option>
                    {patientTreatments.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.treatmentCode} ({t.completedSessionsCount}/35)
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Date *</label>
                  <input
                    type="date"
                    required
                    value={bookForm.appointmentDate}
                    onChange={(e) =>
                      setBookForm((f) => ({ ...f, appointmentDate: e.target.value }))
                    }
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Start Time *</label>
                  <input
                    type="time"
                    required
                    value={bookForm.startTime}
                    onChange={(e) => setBookForm((f) => ({ ...f, startTime: e.target.value }))}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Duration (min)</label>
                  <input
                    type="number"
                    required
                    min={15}
                    max={180}
                    step={15}
                    value={bookForm.durationMinutes}
                    onChange={(e) =>
                      setBookForm((f) => ({ ...f, durationMinutes: e.target.value }))
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg tabular-nums"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">EECP Machine / Bed *</label>
                <select
                  required
                  value={bookForm.machineId}
                  onChange={(e) => setBookForm((f) => ({ ...f, machineId: e.target.value }))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  {(data?.machines ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.code} — {m.name} ({m.status})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Assigned Operator</label>
                  <select
                    value={bookForm.staffId}
                    onChange={(e) => setBookForm((f) => ({ ...f, staffId: e.target.value }))}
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
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Assigned Doctor</label>
                  <select
                    value={bookForm.doctorId}
                    onChange={(e) => setBookForm((f) => ({ ...f, doctorId: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Unassigned</option>
                    {(data?.staff ?? [])
                      .filter((s) => s.designation.toLowerCase().includes('cardiologist'))
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Booking Notes</label>
                <input
                  type="text"
                  value={bookForm.notes}
                  onChange={(e) => setBookForm((f) => ({ ...f, notes: e.target.value }))}
                  placeholder="Optional instructions or session prep notes"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowBookModal(false);
                    setEditingAppointment(null);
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
                  {editingAppointment ? 'Save Changes' : 'Confirm Booking'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
