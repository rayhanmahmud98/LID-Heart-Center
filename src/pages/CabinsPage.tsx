import { useEffect, useState, type FormEvent } from 'react';
import { DoorOpen, Edit3, Plus, Trash2, X } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { getDhakaDateIso } from '../shared/date.ts';
import type { Appointment, Cabin, CabinStatus, CabinType } from '../shared/types.ts';

const CABIN_TYPES: CabinType[] = ['EECP', 'Consultation', 'Detox', 'General'];
const CABIN_STATUSES: CabinStatus[] = ['Available', 'Occupied', 'Maintenance', 'Inactive'];

export function CabinsPage() {
  const { can } = useAuth();
  const canManageCabins = can('cabins.manage');
  const [cabins, setCabins] = useState<Cabin[]>([]);
  const [todaysAppointments, setTodaysAppointments] = useState<Appointment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [feedback, setFeedback] = useState('');

  const [typeFilter, setTypeFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [showModal, setShowModal] = useState(false);
  const [editingCabin, setEditingCabin] = useState<Cabin | null>(null);

  const [form, setForm] = useState({
    cabinNumber: '',
    cabinName: '',
    cabinType: 'EECP' as CabinType,
    status: 'Available' as CabinStatus,
    notes: '',
  });

  const today = getDhakaDateIso();

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<{ cabins: Cabin[] }>('/api/cabins');
      setCabins(res.cabins);
      if (can('appointments.view')) {
        const aptRes = await apiFetch<{ appointments: Appointment[] }>(`/api/appointments?date=${today}`);
        setTodaysAppointments(aptRes.appointments.filter((a) => a.status !== 'Cancelled'));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load clinic cabins.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const openNewModal = () => {
    setEditingCabin(null);
    setModalError('');
    setForm({
      cabinNumber: '',
      cabinName: '',
      cabinType: 'Detox',
      status: 'Available',
      notes: '',
    });
    setShowModal(true);
  };

  const openEditModal = (c: Cabin) => {
    setEditingCabin(c);
    setModalError('');
    setForm({
      cabinNumber: c.cabinNumber,
      cabinName: c.cabinName,
      cabinType: c.cabinType,
      status: c.status,
      notes: c.notes,
    });
    setShowModal(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setModalError('');
    setFeedback('');
    try {
      if (editingCabin) {
        await apiFetch(`/api/cabins/${editingCabin.id}`, {
          method: 'PATCH',
          body: JSON.stringify(form),
        });
        setFeedback(`Updated cabin ${form.cabinNumber}.`);
      } else {
        const res = await apiFetch<{ cabin: Cabin }>('/api/cabins', {
          method: 'POST',
          body: JSON.stringify(form),
        });
        setFeedback(`Created cabin ${res.cabin.cabinNumber} (${res.cabin.cabinName}).`);
      }
      setShowModal(false);
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to save cabin.');
    }
  };

  const handleDeleteOrDeactivate = async (c: Cabin) => {
    setError('');
    setFeedback('');
    try {
      const res = await apiFetch<{ deleted?: boolean; deactivated?: boolean }>(`/api/cabins/${c.id}`, {
        method: 'DELETE',
      });
      setFeedback(
        res.deactivated
          ? `Cabin ${c.cabinNumber} has linked appointments/machines and was marked Inactive.`
          : `Deleted cabin ${c.cabinNumber}.`,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to remove cabin.');
    }
  };

  if (loading && cabins.length === 0) {
    return <div className="p-8 text-sm text-slate-500">Loading clinic cabins &amp; suites...</div>;
  }

  const filtered = cabins.filter((c) => {
    if (typeFilter !== 'ALL' && c.cabinType !== typeFilter) return false;
    if (statusFilter !== 'ALL' && c.status !== statusFilter) return false;
    return true;
  });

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

      {/* Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            aria-label="Filter cabin type"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="px-3 py-2 border border-slate-300 rounded-lg bg-white"
          >
            <option value="ALL">All Cabin Types</option>
            {CABIN_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter cabin status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 border border-slate-300 rounded-lg bg-white"
          >
            <option value="ALL">All Statuses</option>
            {CABIN_STATUSES.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>
          {!canManageCabins && (
            <span className="text-slate-500 ml-2">
              Read-only view · Requires cabins.manage permission to add, edit, or deactivate cabin numbers
            </span>
          )}
        </div>

        {canManageCabins && (
          <button
            type="button"
            onClick={openNewModal}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg text-xs font-semibold"
          >
            <Plus className="w-4 h-4" />
            <span>Add Cabin Number</span>
          </button>
        )}
      </div>

      {/* Cabins Grid */}
      <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {filtered.map((c) => {
          const bookingsToday = todaysAppointments.filter((a) => a.cabinId === c.id);
          return (
            <div key={c.id} className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col justify-between gap-3">
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <DoorOpen className="w-4 h-4 text-[#DC2626] shrink-0" aria-hidden="true" />
                    <div>
                      <div className="font-mono text-xs font-bold text-slate-900">{c.cabinNumber}</div>
                      <div className="text-sm font-semibold text-slate-900">{c.cabinName}</div>
                    </div>
                  </div>
                  <span
                    className={`text-[11px] font-semibold ${
                      c.status === 'Available'
                        ? 'text-emerald-700'
                        : c.status === 'Occupied'
                          ? 'text-amber-700'
                          : c.status === 'Maintenance'
                            ? 'text-[#DC2626]'
                            : 'text-slate-400'
                    }`}
                  >
                    {c.status}
                  </span>
                </div>
                <div className="mt-2 text-xs text-slate-600">
                  Type: <strong>{c.cabinType}</strong> · Today&apos;s bookings:{' '}
                  <strong className="font-mono tabular-nums">{bookingsToday.length}</strong>
                </div>
                {c.notes && <div className="mt-1 text-[11px] text-slate-500">{c.notes}</div>}
              </div>

              {canManageCabins && (
                <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 text-xs">
                  <button
                    type="button"
                    onClick={() => openEditModal(c)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded text-slate-700 hover:bg-slate-50 font-medium"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Edit</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteOrDeactivate(c)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 border border-red-200 text-[#DC2626] rounded hover:bg-red-50 font-medium"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete / Deactivate</span>
                  </button>
                </div>
              )}
            </div>
          );
        })}
        {filtered.length === 0 && (
          <div className="col-span-full bg-white border border-slate-200 rounded-xl p-8 text-center text-xs text-slate-500">
            No cabins match the current filter.
          </div>
        )}
      </section>

      {/* Add / Edit Cabin Modal */}
      {showModal && canManageCabins && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">
                {editingCabin ? `Edit Cabin ${editingCabin.cabinNumber}` : 'Add Clinic Cabin'}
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
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Cabin Number *</label>
                  <input required value={form.cabinNumber} onChange={(e) => setForm((f) => ({ ...f, cabinNumber: e.target.value }))} placeholder="e.g. C-201" className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Cabin Type *</label>
                  <select value={form.cabinType} onChange={(e) => setForm((f) => ({ ...f, cabinType: e.target.value as CabinType }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white">
                    {CABIN_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Cabin Name *</label>
                  <input required value={form.cabinName} onChange={(e) => setForm((f) => ({ ...f, cabinName: e.target.value }))} placeholder="Detox Suite 2" className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Status</label>
                  <select value={form.status} onChange={(e) => setForm((f) => ({ ...f, status: e.target.value as CabinStatus }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white">
                    {CABIN_STATUSES.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Notes</label>
                <textarea rows={2} value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowModal(false)} className="px-4 py-2 border border-slate-300 rounded-lg">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg font-semibold">
                  {editingCabin ? 'Save Cabin' : 'Create Cabin'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
