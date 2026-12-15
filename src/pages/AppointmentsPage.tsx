import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CalendarClock, ChevronLeft, ChevronRight, Edit3, Plus, X } from 'lucide-react';
import { addDays, addMonths, format, startOfMonth, startOfWeek, endOfMonth, endOfWeek, eachDayOfInterval } from 'date-fns';
import { apiFetch } from '../lib/api.ts';
import {
  APPOINTMENT_TYPE_OPTIONS,
  buildConsultationBookingPreview,
  formatEnrollmentTargetLabel,
  getAppointmentTypeMeta,
} from '../lib/clinicUi.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { getDhakaDateIso } from '../shared/date.ts';
import { formatBdt } from '../shared/money.ts';
import type {
  Appointment,
  AppointmentStatus,
  Cabin,
  Doctor,
  EecpMachine,
  EecpTreatment,
  Patient,
  ServiceEnrollment,
  StaffProfile,
} from '../shared/types.ts';

type AppointmentType = Appointment['appointmentType'];

interface AppointmentsPayload {
  appointments: Appointment[];
  machines: EecpMachine[];
  cabins: Cabin[];
  patients: Patient[];
  treatments: EecpTreatment[];
  serviceEnrollments: ServiceEnrollment[];
  staff: StaffProfile[];
  doctorsCatalog: Doctor[];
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
  const { isSuperAdmin, can } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlType = searchParams.get('type') ?? 'ALL';

  const [data, setData] = useState<AppointmentsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [feedback, setFeedback] = useState('');

  const [viewMode, setViewMode] = useState<ViewMode>('daily');
  const [selectedDate, setSelectedDate] = useState(getDhakaDateIso());
  const [machineFilter, setMachineFilter] = useState('ALL');
  const [typeFilter, setTypeFilter] = useState(urlType || 'ALL');
  const [showBookModal, setShowBookModal] = useState(false);
  const [editingAppointment, setEditingAppointment] = useState<Appointment | null>(null);

  const [bookForm, setBookForm] = useState({
    patientId: '',
    treatmentId: '',
    serviceEnrollmentId: '',
    sessionNumber: '',
    machineId: '',
    cabinId: '',
    staffId: '',
    doctorRecordId: '',
    appointmentDate: getDhakaDateIso(),
    startTime: '11:00',
    durationMinutes: '60',
    appointmentType: 'EECP Session' as AppointmentType,
    feeWaived: false,
    feeWaiverReason: '',
    notes: '',
  });

  useEffect(() => {
    setTypeFilter(urlType || 'ALL');
  }, [urlType]);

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

  const canWaiveFee = isSuperAdmin || can('payments.verify') || can('doctors.fees.manage');

  const getDefaultTypeFromFilter = (): AppointmentType => {
    if (
      typeFilter === 'EECP Session' ||
      typeFilter === 'Detox Session' ||
      typeFilter === 'Doctor Consultation' ||
      typeFilter === 'Diet Card Follow-up'
    ) {
      return typeFilter;
    }
    return 'EECP Session';
  };

  const openBookModal = () => {
    const initialType = getDefaultTypeFromFilter();
    const meta = getAppointmentTypeMeta(initialType);
    const firstPatient = data?.patients[0];
    const firstTrt = data?.treatments.find((t) => t.patientId === firstPatient?.id);
    const firstSvcEnr = (data?.serviceEnrollments ?? []).find(
      (se) => se.patientId === firstPatient?.id && se.serviceType === meta.serviceType,
    );
    const availMachine = data?.machines.find((m) => m.status !== 'Maintenance') ?? data?.machines[0];
    const defaultCabin =
      (data?.cabins ?? []).find((c) =>
        meta.serviceType === 'DETOX'
          ? c.cabinType === 'Detox'
          : meta.serviceType === 'CONSULTATION'
            ? c.cabinType === 'Consultation'
            : c.cabinType === 'EECP',
      ) ?? data?.cabins?.[0];
    const firstOperator = data?.staff.find((s) => s.designation.toLowerCase().includes('operator'));
    const firstDoc =
      (data?.doctorsCatalog ?? []).find((d) => d.status === 'Active') ?? data?.doctorsCatalog?.[0];

    setEditingAppointment(null);
    setModalError('');
    setBookForm({
      patientId: firstPatient?.id ?? '',
      treatmentId: initialType === 'EECP Session' ? (firstTrt?.id ?? '') : '',
      serviceEnrollmentId: firstSvcEnr?.id ?? '',
      sessionNumber: '',
      machineId: meta.requiresMachine ? (availMachine?.id ?? '') : '',
      cabinId: defaultCabin?.id ?? '',
      staffId: firstOperator?.id ?? '',
      doctorRecordId: firstDoc?.id ?? '',
      appointmentDate: selectedDate,
      startTime: '11:00',
      durationMinutes: String(meta.defaultDurationMinutes),
      appointmentType: initialType,
      feeWaived: false,
      feeWaiverReason: '',
      notes: '',
    });
    setShowBookModal(true);
  };

  const openEditModal = (apt: Appointment) => {
    const [sh, sm] = apt.startTime.split(':').map(Number);
    const [eh, em] = apt.endTime.split(':').map(Number);
    const diff = eh * 60 + em - (sh * 60 + sm);
    setEditingAppointment(apt);
    setModalError('');
    setBookForm({
      patientId: apt.patientId,
      treatmentId: apt.treatmentId ?? '',
      serviceEnrollmentId: apt.serviceEnrollmentId ?? '',
      sessionNumber: apt.sessionNumber ? String(apt.sessionNumber) : '',
      machineId: apt.machineId ?? '',
      cabinId: apt.cabinId ?? '',
      staffId: apt.staffId ?? '',
      doctorRecordId: apt.doctorRecordId ?? '',
      appointmentDate: apt.appointmentDate,
      startTime: apt.startTime,
      durationMinutes: String(diff > 0 ? diff : 60),
      appointmentType: apt.appointmentType,
      feeWaived: Boolean(apt.feeWaived),
      feeWaiverReason: apt.feeWaiverReason ?? '',
      notes: apt.notes,
    });
    setShowBookModal(true);
  };

  const handleBook = async (e: FormEvent) => {
    e.preventDefault();
    setModalError('');
    setFeedback('');
    const meta = getAppointmentTypeMeta(bookForm.appointmentType);
    try {
      const payload = {
        patientId: bookForm.patientId,
        appointmentType: bookForm.appointmentType,
        serviceType: meta.serviceType,
        treatmentId: bookForm.appointmentType === 'EECP Session' ? bookForm.treatmentId || null : null,
        serviceEnrollmentId: bookForm.serviceEnrollmentId || null,
        sessionNumber: bookForm.sessionNumber ? Number(bookForm.sessionNumber) : null,
        machineId: meta.requiresMachine ? bookForm.machineId || null : null,
        cabinId: bookForm.cabinId || null,
        staffId: bookForm.staffId || null,
        doctorRecordId: bookForm.doctorRecordId || null,
        appointmentDate: bookForm.appointmentDate,
        startTime: bookForm.startTime,
        durationMinutes: Number(bookForm.durationMinutes),
        feeWaived:
          bookForm.appointmentType === 'Doctor Consultation' && canWaiveFee
            ? bookForm.feeWaived
            : false,
        feeWaiverReason:
          bookForm.appointmentType === 'Doctor Consultation' && canWaiveFee && bookForm.feeWaived
            ? bookForm.feeWaiverReason
            : '',
        notes: bookForm.notes,
      };

      if (editingAppointment) {
        const res = await apiFetch<{ appointment: Appointment }>(
          `/api/appointments/${editingAppointment.id}`,
          { method: 'PATCH', body: JSON.stringify(payload) },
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
          body: JSON.stringify(payload),
        });
        setShowBookModal(false);
        setFeedback(
          `Booked ${res.appointment.appointmentCode} (${res.appointment.appointmentType}) for ${res.appointment.patientName}.`,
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

  const allAppointments = (data?.appointments ?? []).filter((a) => {
    if (machineFilter !== 'ALL' && a.machineId !== machineFilter) return false;
    if (typeFilter !== 'ALL' && a.appointmentType !== typeFilter) return false;
    return true;
  });

  const selectedDateObj = new Date(`${selectedDate}T00:00:00`);
  const weekDays = eachDayOfInterval({
    start: startOfWeek(selectedDateObj, { weekStartsOn: 6 }),
    end: endOfWeek(selectedDateObj, { weekStartsOn: 6 }),
  });
  const monthDays = eachDayOfInterval({
    start: startOfWeek(startOfMonth(selectedDateObj), { weekStartsOn: 6 }),
    end: endOfWeek(endOfMonth(selectedDateObj), { weekStartsOn: 6 }),
  });

  const dailyList = allAppointments
    .filter((a) => a.appointmentDate === selectedDate)
    .sort((a, b) => a.startTime.localeCompare(b.startTime));

  const currentTypeMeta = getAppointmentTypeMeta(bookForm.appointmentType);
  const patientTreatments = (data?.treatments ?? []).filter((t) => t.patientId === bookForm.patientId);
  const patientServiceEnrollments = (data?.serviceEnrollments ?? []).filter(
    (se) => se.patientId === bookForm.patientId && se.serviceType === currentTypeMeta.serviceType,
  );

  const selectedPatient = (data?.patients ?? []).find((p) => p.id === bookForm.patientId) ?? null;
  const selectedDoctor =
    (data?.doctorsCatalog ?? []).find((d) => d.id === bookForm.doctorRecordId) ?? null;
  const patientAppointments = (data?.appointments ?? []).filter(
    (a) => a.patientId === bookForm.patientId && a.id !== editingAppointment?.id,
  );
  const consultationPreview =
    bookForm.appointmentType === 'Doctor Consultation' && selectedPatient
      ? buildConsultationBookingPreview({
          appointmentType: bookForm.appointmentType,
          appointmentDate: bookForm.appointmentDate,
          patient: selectedPatient,
          appointments: patientAppointments,
          doctor: selectedDoctor,
          feeWaived: bookForm.feeWaived,
        })
      : null;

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
            value={typeFilter}
            onChange={(e) => {
              const next = e.target.value;
              setTypeFilter(next);
              if (next === 'ALL') {
                setSearchParams({});
              } else {
                setSearchParams({ type: next });
              }
            }}
            aria-label="Filter by appointment type"
            className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white font-medium"
          >
            <option value="ALL">All Appointment Types</option>
            {APPOINTMENT_TYPE_OPTIONS.map((opt) => (
              <option key={opt.type} value={opt.type}>
                {opt.label}
              </option>
            ))}
            <option value="Follow-up">Legacy Follow-up</option>
          </select>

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
            Clinic Hours: {data?.operatingHours.start}–{data?.operatingHours.end}
          </span>
          {can('appointments.create') && (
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
              <span>
                Daily Schedule — {selectedDate} ({dailyList.length} appointments
                {typeFilter !== 'ALL' ? ` · ${typeFilter}` : ''})
              </span>
            </h2>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2.5 px-4 font-semibold">Code</th>
                  <th className="py-2.5 px-4 font-semibold">Time Slot</th>
                  <th className="py-2.5 px-4 font-semibold">Patient</th>
                  <th className="py-2.5 px-4 font-semibold">Type &amp; Fee Policy</th>
                  <th className="py-2.5 px-4 font-semibold">Machine / Cabin</th>
                  <th className="py-2.5 px-4 font-semibold">Doctor / Staff</th>
                  <th className="py-2.5 px-4 font-semibold">Status</th>
                  {can('appointments.edit') && (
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
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-800">{apt.appointmentType}</div>
                      {apt.appointmentType === 'Doctor Consultation' && (
                        <div className="text-[11px] text-slate-500">
                          {apt.feeWaived
                            ? 'Waived (৳0)'
                            : (apt.consultationFeePaisa ?? 0) > 0
                              ? `${formatBdt(apt.consultationFeePaisa ?? 0)} (${apt.feePolicyApplied ?? 'Renewal Fee'})`
                              : apt.feePolicyApplied ?? 'Free First Month'}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-slate-700">
                      {apt.machineName || (apt.cabinNumber ? `Cabin ${apt.cabinNumber}` : 'Clinic Room')}
                      {apt.machineName && apt.cabinNumber ? (
                        <div className="text-[11px] text-slate-500">Cabin {apt.cabinNumber}</div>
                      ) : null}
                    </td>
                    <td className="py-3 px-4 text-slate-600">
                      {apt.doctorName ?? apt.staffName ?? 'Unassigned'}
                    </td>
                    <td className="py-3 px-4">
                      {can('appointments.edit') || can('appointments.cancel') ? (
                        <select
                          aria-label={`Status for ${apt.appointmentCode}`}
                          value={apt.status}
                          onChange={(e) =>
                            void handleStatusChange(apt.id, e.target.value as AppointmentStatus)
                          }
                          className="px-2 py-1 text-xs border border-slate-300 rounded-md bg-white font-medium"
                        >
                          {STATUS_ACTIONS.map((st) => {
                            const isCancel = st === 'Cancelled' || st === 'No Show';
                            const allowed = isCancel ? can('appointments.cancel') : can('appointments.edit');
                            return (
                              <option key={st} value={st} disabled={!allowed && st !== apt.status}>
                                {st}
                              </option>
                            );
                          })}
                        </select>
                      ) : (
                        <span className="font-semibold text-slate-700">{apt.status}</span>
                      )}
                    </td>
                    {can('appointments.edit') && (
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
                    <td colSpan={can('appointments.edit') ? 8 : 7} className="py-10 text-center text-slate-500">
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
                      <div className="text-slate-500 truncate">{a.appointmentType}</div>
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

      {/* Book / Reschedule Appointment Modal */}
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
                    const se = (data?.serviceEnrollments ?? []).find(
                      (x) => x.patientId === pid && x.serviceType === currentTypeMeta.serviceType,
                    );
                    setBookForm((f) => ({
                      ...f,
                      patientId: pid,
                      treatmentId: trt?.id ?? '',
                      serviceEnrollmentId: se?.id ?? '',
                    }));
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

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Appointment Type *</label>
                  <select
                    value={bookForm.appointmentType}
                    onChange={(e) => {
                      const nextType = e.target.value as AppointmentType;
                      const nextMeta = getAppointmentTypeMeta(nextType);
                      const availMachine = data?.machines.find((m) => m.status !== 'Maintenance') ?? data?.machines[0];
                      const nextSe = (data?.serviceEnrollments ?? []).find(
                        (se) => se.patientId === bookForm.patientId && se.serviceType === nextMeta.serviceType,
                      );
                      setBookForm((f) => ({
                        ...f,
                        appointmentType: nextType,
                        durationMinutes: String(nextMeta.defaultDurationMinutes),
                        machineId: nextMeta.requiresMachine ? (f.machineId || availMachine?.id || '') : '',
                        serviceEnrollmentId: nextSe?.id ?? '',
                        feeWaived: false,
                        feeWaiverReason: '',
                      }));
                    }}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    {APPOINTMENT_TYPE_OPTIONS.map((opt) => (
                      <option key={opt.type} value={opt.type}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                {bookForm.appointmentType === 'EECP Session' ? (
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Linked EECP Package</label>
                    <select
                      disabled={Boolean(editingAppointment)}
                      value={bookForm.treatmentId}
                      onChange={(e) => setBookForm((f) => ({ ...f, treatmentId: e.target.value }))}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white disabled:bg-slate-100"
                    >
                      <option value="">None / Unlinked</option>
                      {patientTreatments.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.treatmentCode} ({t.completedSessionsCount}/{t.totalSessionsTarget ?? 36})
                        </option>
                      ))}
                    </select>
                  </div>
                ) : bookForm.appointmentType === 'Detox Session' || bookForm.appointmentType === 'Diet Card Follow-up' ? (
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Linked Service Enrollment</label>
                    <select
                      disabled={Boolean(editingAppointment)}
                      value={bookForm.serviceEnrollmentId}
                      onChange={(e) => setBookForm((f) => ({ ...f, serviceEnrollmentId: e.target.value }))}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white disabled:bg-slate-100"
                    >
                      <option value="">None / Walk-in</option>
                      {patientServiceEnrollments.map((se) => (
                        <option key={se.id} value={se.id}>
                          {formatEnrollmentTargetLabel(se)}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Consulting Doctor *</label>
                    <select
                      required
                      value={bookForm.doctorRecordId}
                      onChange={(e) => setBookForm((f) => ({ ...f, doctorRecordId: e.target.value }))}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="">Select doctor...</option>
                      {(data?.doctorsCatalog ?? []).filter((d) => d.status === 'Active').map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name} (Renewal {formatBdt(d.renewalFeePaisa)})
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {consultationPreview && (
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">{consultationPreview.headline}</span>
                    <span className="font-mono font-bold text-[#DC2626] tabular-nums">
                      {formatBdt(consultationPreview.payablePaisa)}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-600">{consultationPreview.detail}</div>
                  {canWaiveFee && consultationPreview.entitlement.consultationFeePaisa > 0 && (
                    <div className="pt-2 border-t border-slate-200 space-y-2">
                      <label className="flex items-center gap-2 font-medium text-slate-800 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={bookForm.feeWaived}
                          onChange={(e) =>
                            setBookForm((f) => ({ ...f, feeWaived: e.target.checked }))
                          }
                        />
                        <span>Authorize Renewal Fee Waiver (৳0)</span>
                      </label>
                      {bookForm.feeWaived && (
                        <input
                          type="text"
                          required
                          minLength={5}
                          value={bookForm.feeWaiverReason}
                          onChange={(e) =>
                            setBookForm((f) => ({ ...f, feeWaiverReason: e.target.value }))
                          }
                          placeholder="Audit reason for waiving consultation renewal fee..."
                          className="w-full px-3 py-1.5 border border-slate-300 rounded-lg bg-white"
                        />
                      )}
                    </div>
                  )}
                </div>
              )}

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
                    max={240}
                    step={5}
                    value={bookForm.durationMinutes}
                    onChange={(e) =>
                      setBookForm((f) => ({ ...f, durationMinutes: e.target.value }))
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg tabular-nums"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {currentTypeMeta.requiresMachine && (
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">EECP Machine / Bed *</label>
                    <select
                      required
                      value={bookForm.machineId}
                      onChange={(e) => setBookForm((f) => ({ ...f, machineId: e.target.value }))}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="">Select machine...</option>
                      {(data?.machines ?? []).map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.code} — {m.name} ({m.status})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className={currentTypeMeta.requiresMachine ? '' : 'sm:col-span-2'}>
                  <label className="block font-semibold text-slate-700 mb-1">Clinic Cabin / Room</label>
                  <select
                    value={bookForm.cabinId}
                    onChange={(e) => setBookForm((f) => ({ ...f, cabinId: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Any Available Room</option>
                    {(data?.cabins ?? []).filter((c) => c.status !== 'Inactive').map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.cabinNumber} — {c.cabinName} ({c.cabinType})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Assigned Operator / Nurse</label>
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
                {bookForm.appointmentType !== 'Doctor Consultation' && (
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Supervising Doctor</label>
                    <select
                      value={bookForm.doctorRecordId}
                      onChange={(e) => setBookForm((f) => ({ ...f, doctorRecordId: e.target.value }))}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="">Unassigned</option>
                      {(data?.doctorsCatalog ?? []).filter((d) => d.status === 'Active').map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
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
