import { useEffect, useState, type FormEvent } from 'react';
import { Edit3, Plus, UserCog, X } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { getDhakaDateIso } from '../shared/date.ts';
import { formatBdt } from '../shared/money.ts';
import type { EmploymentStatus, StaffProfile } from '../shared/types.ts';

interface StaffPayload {
  staff: StaffProfile[];
  canViewSalary: boolean;
}

const DEPARTMENTS = [
  'Administration',
  'Cardiology',
  'EECP Clinical',
  'Front Desk',
  'Finance & Accounts',
  'Nursing & Support',
];

const EMPLOYMENT_STATUSES: EmploymentStatus[] = ['Active', 'On Leave', 'Resigned', 'Terminated'];

export function StaffUsersPage() {
  const { can } = useAuth();
  const [data, setData] = useState<StaffPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [deptFilter, setDeptFilter] = useState('ALL');
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingStaff, setEditingStaff] = useState<StaffProfile | null>(null);

  const [form, setForm] = useState({
    name: '',
    phone: '',
    email: '',
    department: 'EECP Clinical',
    designation: 'EECP Therapy Technician',
    joiningDate: getDhakaDateIso(),
    employmentStatus: 'Active' as EmploymentStatus,
    salaryBdt: '25000',
    notes: '',
  });

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<StaffPayload>('/api/admin/staff');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load staff directory.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const openAddModal = () => {
    setEditingStaff(null);
    setModalError('');
    setForm({
      name: '',
      phone: '',
      email: '',
      department: 'EECP Clinical',
      designation: 'EECP Therapy Technician',
      joiningDate: getDhakaDateIso(),
      employmentStatus: 'Active',
      salaryBdt: '25000',
      notes: '',
    });
    setShowAddModal(true);
  };

  const openEditModal = (s: StaffProfile) => {
    setEditingStaff(s);
    setModalError('');
    setForm({
      name: s.name,
      phone: s.phone,
      email: s.email,
      department: s.department,
      designation: s.designation,
      joiningDate: s.joiningDate,
      employmentStatus: s.employmentStatus,
      salaryBdt: s.salaryPaisa !== undefined ? String(Math.round(s.salaryPaisa / 100)) : '0',
      notes: s.notes,
    });
    setShowAddModal(true);
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setModalError('');
    try {
      if (editingStaff) {
        await apiFetch(`/api/admin/staff/${editingStaff.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: form.name,
            phone: form.phone,
            email: form.email,
            department: form.department,
            designation: form.designation,
            joiningDate: form.joiningDate,
            employmentStatus: form.employmentStatus,
            notes: form.notes,
            ...(data?.canViewSalary ? { salaryBdt: Number(form.salaryBdt) } : {}),
          }),
        });
        setFeedback(`Updated staff profile ${form.name} (${editingStaff.staffCode}).`);
      } else {
        await apiFetch('/api/admin/staff', {
          method: 'POST',
          body: JSON.stringify({
            ...form,
            salaryBdt: data?.canViewSalary ? Number(form.salaryBdt) : 0,
          }),
        });
        setFeedback('Added staff profile to directory.');
      }
      setShowAddModal(false);
      setEditingStaff(null);
      setForm({ ...form, name: '', phone: '', email: '', notes: '' });
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to save staff profile.');
    }
  };

  if (loading && !data) {
    return <div className="p-8 text-sm text-slate-500">Loading clinic staff directory...</div>;
  }

  const visibleStaff = (data?.staff ?? []).filter(
    (s) => deptFilter === 'ALL' || s.department === deptFilter,
  );

  return (
    <div className="space-y-5">
      {error && (
        <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-4 py-3 rounded-xl text-sm flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} className="text-xs font-semibold underline">Dismiss</button>
        </div>
      )}
      {feedback && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-xl text-sm flex items-center justify-between">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback('')} className="text-xs font-semibold underline">Dismiss</button>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h2 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
            <UserCog className="w-4 h-4 text-[#DC2626]" aria-hidden="true" />
            <span>Clinic Staff &amp; Medical Personnel ({visibleStaff.length})</span>
          </h2>
          <select
            value={deptFilter}
            onChange={(e) => setDeptFilter(e.target.value)}
            aria-label="Filter by department"
            className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
          >
            <option value="ALL">All Departments</option>
            {DEPARTMENTS.map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
        </div>

        {can('staff.manage') && (
          <button
            type="button"
            onClick={openAddModal}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg text-xs font-semibold"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>Add Staff Member</span>
          </button>
        )}
      </div>

      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-3 px-4 font-semibold">Staff Code</th>
                <th className="py-3 px-4 font-semibold">Name &amp; Designation</th>
                <th className="py-3 px-4 font-semibold">Department</th>
                <th className="py-3 px-4 font-semibold">Contact</th>
                <th className="py-3 px-4 font-semibold">Joining Date</th>
                {data?.canViewSalary && (
                  <th className="py-3 px-4 font-semibold text-right">Monthly Salary</th>
                )}
                <th className="py-3 px-4 font-semibold">Status</th>
                {can('staff.manage') && (
                  <th className="py-3 px-4 font-semibold text-right">Action</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visibleStaff.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50/70">
                  <td className="py-3 px-4 font-mono font-bold text-slate-700">{s.staffCode}</td>
                  <td className="py-3 px-4">
                    <div className="font-semibold text-slate-900">{s.name}</div>
                    <div className="text-[11px] text-slate-500">{s.designation}</div>
                  </td>
                  <td className="py-3 px-4 text-slate-700">{s.department}</td>
                  <td className="py-3 px-4">
                    <div className="font-mono text-slate-800">{s.phone}</div>
                    <div className="text-[11px] text-slate-500">{s.email}</div>
                  </td>
                  <td className="py-3 px-4 font-mono tabular-nums text-slate-600">{s.joiningDate}</td>
                  {data?.canViewSalary && (
                    <td className="py-3 px-4 text-right font-mono font-semibold text-slate-900 tabular-nums">
                      {s.salaryPaisa ? formatBdt(s.salaryPaisa) : 'Honorarium / Contract'}
                    </td>
                  )}
                  <td className="py-3 px-4">
                    <span
                      className={`font-semibold ${
                        s.employmentStatus === 'Active' ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {s.employmentStatus}
                    </span>
                  </td>
                  {can('staff.manage') && (
                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => openEditModal(s)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded-md hover:bg-slate-50 font-medium text-slate-700"
                      >
                        <Edit3 className="w-3 h-3" aria-hidden="true" />
                        <span>Edit</span>
                      </button>
                    </td>
                  )}
                </tr>
              ))}
              {visibleStaff.length === 0 && (
                <tr>
                  <td
                    colSpan={6 + (data?.canViewSalary ? 1 : 0) + (can('staff.manage') ? 1 : 0)}
                    className="py-8 text-center text-slate-500"
                  >
                    No staff profiles match the selected department.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-xl p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">
                {editingStaff ? `Edit ${editingStaff.staffCode}` : 'Add Staff Profile'}
              </h3>
              <button type="button" onClick={() => { setShowAddModal(false); setEditingStaff(null); setModalError(''); }}><X className="w-4 h-4" /></button>
            </div>
            <form onSubmit={handleCreate} className="space-y-3">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              <div>
                <label className="block font-semibold mb-1">Full Name *</label>
                <input type="text" required value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Phone *</label>
                  <input type="text" required value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Email</label>
                  <input type="email" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Department *</label>
                  <select value={form.department} onChange={(e) => setForm((f) => ({ ...f, department: e.target.value }))} className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white">
                    {DEPARTMENTS.map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Designation *</label>
                  <input type="text" required value={form.designation} onChange={(e) => setForm((f) => ({ ...f, designation: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Joining Date</label>
                  <input type="date" required value={form.joiningDate} onChange={(e) => setForm((f) => ({ ...f, joiningDate: e.target.value }))} className="w-full px-2 py-2 border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Status</label>
                  <select value={form.employmentStatus} onChange={(e) => setForm((f) => ({ ...f, employmentStatus: e.target.value as EmploymentStatus }))} className="w-full px-2 py-2 border border-slate-300 rounded-lg bg-white">
                    {EMPLOYMENT_STATUSES.map((st) => <option key={st} value={st}>{st}</option>)}
                  </select>
                </div>
                {data?.canViewSalary && (
                  <div>
                    <label className="block font-semibold mb-1">Salary (BDT)</label>
                    <input type="number" min={0} value={form.salaryBdt} onChange={(e) => setForm((f) => ({ ...f, salaryBdt: e.target.value }))} className="w-full px-2.5 py-2 border border-slate-300 rounded-lg font-mono" />
                  </div>
                )}
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => { setShowAddModal(false); setEditingStaff(null); setModalError(''); }} className="px-4 py-2 border border-slate-300 rounded-lg">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-[#DC2626] text-white rounded-lg font-semibold">
                  {editingStaff ? 'Update Staff Profile' : 'Save Staff Profile'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
