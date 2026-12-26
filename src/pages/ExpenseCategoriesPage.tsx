import { useEffect, useState, type FormEvent } from 'react';
import { Edit3, FolderCog, Plus, Trash2, X } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import type { ExpenseCategoryRecord, ExpenseCategoryStatus } from '../shared/types.ts';

export function ExpenseCategoriesPage() {
  const { can } = useAuth();
  const canManageCategories = can('expenses.categories.manage');
  const [categories, setCategories] = useState<ExpenseCategoryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [feedback, setFeedback] = useState('');

  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<ExpenseCategoryRecord | null>(null);
  const [form, setForm] = useState({
    name: '',
    description: '',
    status: 'Active' as ExpenseCategoryStatus,
  });

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<{ categories: ExpenseCategoryRecord[] }>('/api/expense-categories');
      setCategories(res.categories);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load expense categories.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const openNewModal = () => {
    setEditing(null);
    setModalError('');
    setForm({ name: '', description: '', status: 'Active' });
    setShowModal(true);
  };

  const openEditModal = (cat: ExpenseCategoryRecord) => {
    setEditing(cat);
    setModalError('');
    setForm({ name: cat.name, description: cat.description, status: cat.status });
    setShowModal(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setModalError('');
    setFeedback('');
    try {
      if (editing) {
        await apiFetch(`/api/expense-categories/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify(form),
        });
        setFeedback(`Updated expense category "${form.name}".`);
      } else {
        const res = await apiFetch<{ category: ExpenseCategoryRecord }>('/api/expense-categories', {
          method: 'POST',
          body: JSON.stringify(form),
        });
        setFeedback(`Added custom expense category "${res.category.name}" (${res.category.code}).`);
      }
      setShowModal(false);
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to save expense category.');
    }
  };

  const handleDelete = async (cat: ExpenseCategoryRecord) => {
    setError('');
    setFeedback('');
    try {
      await apiFetch(`/api/expense-categories/${cat.id}`, { method: 'DELETE' });
      setFeedback(`Deleted custom expense category "${cat.name}".`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete category.');
    }
  };

  if (loading && categories.length === 0) {
    return <div className="p-8 text-sm text-slate-500">Loading expense categories...</div>;
  }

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

      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
            <FolderCog className="w-4 h-4 text-[#DC2626]" />
            <span>Dynamic Expense Categories ({categories.length})</span>
          </h2>
          <p className="text-xs text-slate-500">
            Categories managed here populate Expense &amp; Voucher forms immediately. Referenced or system default categories cannot be deleted.
          </p>
        </div>
        {canManageCategories && (
          <button
            type="button"
            onClick={openNewModal}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg text-xs font-semibold"
          >
            <Plus className="w-4 h-4" />
            <span>Add Category</span>
          </button>
        )}
      </div>

      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-3 px-4 font-semibold">Code</th>
                <th className="py-3 px-4 font-semibold">Category Name</th>
                <th className="py-3 px-4 font-semibold">Description</th>
                <th className="py-3 px-4 font-semibold">Type</th>
                <th className="py-3 px-4 font-semibold">Status</th>
                {canManageCategories && <th className="py-3 px-4 font-semibold text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {categories.map((cat) => (
                <tr key={cat.id} className="hover:bg-slate-50/70">
                  <td className="py-3 px-4 font-mono font-semibold text-slate-700">{cat.code}</td>
                  <td className="py-3 px-4 font-semibold text-slate-900">{cat.name}</td>
                  <td className="py-3 px-4 text-slate-600">{cat.description || '—'}</td>
                  <td className="py-3 px-4">
                    <span
                      className={`text-[11px] font-semibold ${
                        cat.isSystem ? 'text-slate-700' : 'text-[#DC2626]'
                      }`}
                    >
                      {cat.isSystem ? 'System Default' : 'Custom'}
                    </span>
                  </td>
                  <td className="py-3 px-4">
                    <span
                      className={`font-semibold ${
                        cat.status === 'Active' ? 'text-emerald-700' : 'text-slate-400'
                      }`}
                    >
                      {cat.status}
                    </span>
                  </td>
                  {canManageCategories && (
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openEditModal(cat)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded text-slate-700 hover:bg-slate-50 font-medium"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>Edit</span>
                        </button>
                        {!cat.isSystem && (
                          <button
                            type="button"
                            onClick={() => void handleDelete(cat)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-red-200 text-[#DC2626] rounded hover:bg-red-50 font-medium"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Delete</span>
                          </button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {showModal && canManageCategories && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">
                {editing ? `Edit Category ${editing.code}` : 'Add Expense Category'}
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
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Category Name *</label>
                <input required value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="e.g. Detox Consumables" className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Description</label>
                <textarea rows={2} value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Status</label>
                <select value={form.status} onChange={(e) => setForm((f) => ({ ...f, status: e.target.value as ExpenseCategoryStatus }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white">
                  <option value="Active">Active</option>
                  <option value="Inactive">Inactive</option>
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowModal(false)} className="px-4 py-2 border border-slate-300 rounded-lg">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg font-semibold">
                  {editing ? 'Save Category' : 'Create Category'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
