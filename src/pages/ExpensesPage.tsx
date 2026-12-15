import { useEffect, useState, type FormEvent } from 'react';
import { CheckCircle2, Download, Plus, Printer, Receipt, X, XCircle } from 'lucide-react';
import { apiFetch, downloadCsv } from '../lib/api.ts';
import { OFFICIAL_CLINIC_LOGO_URL } from '../components/ClinicLogo.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { getDhakaDateIso } from '../shared/date.ts';
import { formatBdt, numberToWordsBDT } from '../shared/money.ts';
import type { Expense, ExpenseCategoryRecord, PaymentMethod } from '../shared/types.ts';

interface ExpensesPayload {
  expenses: Expense[];
  categories: ExpenseCategoryRecord[];
  categorySummary: Array<{ category: string; totalPaisa: number }>;
}

const METHODS: PaymentMethod[] = [
  'Cash',
  'Bank Transfer',
  'bKash/MFS',
  'Nagad/MFS',
  'Card/POS',
  'Other',
];

export function ExpensesPage() {
  const { can } = useAuth();
  const [data, setData] = useState<ExpensesPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [feedback, setFeedback] = useState('');

  const [query, setQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingExpense, setEditingExpense] = useState<Expense | null>(null);
  const [rejectTarget, setRejectTarget] = useState<Expense | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [voucherExpense, setVoucherExpense] = useState<Expense | null>(null);

  const today = getDhakaDateIso();
  const [form, setForm] = useState({
    expenseDate: today,
    categoryId: '',
    category: '',
    description: '',
    amountBdt: '',
    paymentMethod: 'Cash' as PaymentMethod,
    paidTo: '',
    reference: '',
    notes: '',
  });

  const load = async (q = query, cat = categoryFilter, st = statusFilter) => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (q) params.set('q', q);
      if (cat && cat !== 'ALL') params.set('category', cat);
      if (st && st !== 'ALL') params.set('status', st);
      const res = await apiFetch<ExpensesPayload>(`/api/expenses?${params.toString()}`);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load expenses.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load('', 'ALL', 'ALL');
  }, []);

  const openNewModal = () => {
    const activeCats = (data?.categories ?? []).filter((c) => c.status === 'Active');
    const firstCat = activeCats[0] ?? data?.categories[0];
    setEditingExpense(null);
    setModalError('');
    setForm({
      expenseDate: today,
      categoryId: firstCat?.id ?? '',
      category: firstCat?.name ?? '',
      description: '',
      amountBdt: '',
      paymentMethod: 'Cash',
      paidTo: '',
      reference: '',
      notes: '',
    });
    setShowCreateModal(true);
  };

  const openEditModal = (exp: Expense) => {
    const matchedCat = (data?.categories ?? []).find(
      (c) => c.id === exp.categoryId || c.name === exp.category,
    );
    setEditingExpense(exp);
    setModalError('');
    setForm({
      expenseDate: exp.expenseDate,
      categoryId: matchedCat?.id ?? exp.categoryId ?? '',
      category: matchedCat?.name ?? exp.category,
      description: exp.description,
      amountBdt: String(Math.round(exp.amountPaisa / 100)),
      paymentMethod: exp.paymentMethod,
      paidTo: exp.paidTo,
      reference: exp.reference,
      notes: exp.notes,
    });
    setShowCreateModal(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setModalError('');
    const matched = (data?.categories ?? []).find((c) => c.id === form.categoryId);
    const payload = {
      expenseDate: form.expenseDate,
      categoryId: form.categoryId || undefined,
      category: matched?.name ?? form.category,
      description: form.description,
      amountBdt: Number(form.amountBdt),
      paymentMethod: form.paymentMethod,
      paidTo: form.paidTo,
      reference: form.reference,
      notes: form.notes,
    };

    try {
      if (editingExpense) {
        await apiFetch(`/api/expenses/${editingExpense.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setFeedback(
          editingExpense.status === 'Rejected'
            ? `Updated and resubmitted ${editingExpense.voucherNumber} for Approval.`
            : `Updated pending expense ${editingExpense.voucherNumber}.`,
        );
      } else {
        const res = await apiFetch<{ expense: Expense }>('/api/expenses', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setFeedback(`Recorded expense ${res.expense.voucherNumber} (Pending Approval).`);
      }
      setShowCreateModal(false);
      setEditingExpense(null);
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to save expense.');
    }
  };

  const handleApprove = async (exp: Expense) => {
    setError('');
    try {
      await apiFetch(`/api/expenses/${exp.id}/approve`, { method: 'POST' });
      setFeedback(`Approved expense voucher ${exp.voucherNumber}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to approve expense.');
    }
  };

  const handleReject = async (e: FormEvent) => {
    e.preventDefault();
    if (!rejectTarget) return;
    setModalError('');
    try {
      await apiFetch(`/api/expenses/${rejectTarget.id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: rejectReason }),
      });
      setFeedback(`Rejected expense voucher ${rejectTarget.voucherNumber}.`);
      setRejectTarget(null);
      setRejectReason('');
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to reject expense.');
    }
  };

  const handleExportCsv = () => {
    if (!data) return;
    downloadCsv(
      `lid-expenses-${today}.csv`,
      ['Voucher #', 'Expense Code', 'Date', 'Category', 'Description', 'Paid To', 'Method', 'Amount (BDT)', 'Status'],
      data.expenses.map((e) => [
        e.voucherNumber,
        e.expenseCode,
        e.expenseDate,
        e.category,
        e.description,
        e.paidTo,
        e.paymentMethod,
        (e.amountPaisa / 100).toFixed(2),
        e.status,
      ]),
    );
  };

  if (loading && !data) {
    return <div className="p-8 text-sm text-slate-500">Loading clinic expense vouchers...</div>;
  }

  const allCategories = data?.categories ?? [];
  const selectableCategories = allCategories.filter(
    (c) => c.status === 'Active' || c.id === form.categoryId || c.name === form.category,
  );

  return (
    <div className="space-y-5">
      {error && (
        <div
          role="alert"
          className="bg-red-50 border border-red-200 text-red-800 px-4 py-3 rounded-xl text-sm flex items-center justify-between no-print"
        >
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} className="text-xs font-semibold underline">
            Dismiss
          </button>
        </div>
      )}
      {feedback && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-xl text-sm flex items-center justify-between no-print">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback('')} className="text-xs font-semibold underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Filter & Actions */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3 no-print">
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search voucher, payee, description..."
            className="px-3 py-2 text-xs border border-slate-300 rounded-lg w-56"
          />
          <select
            aria-label="Filter by expense category"
            value={categoryFilter}
            onChange={(e) => {
              setCategoryFilter(e.target.value);
              void load(query, e.target.value, statusFilter);
            }}
            className="px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
          >
            <option value="ALL">All Categories</option>
            {allCategories.map((c) => (
              <option key={c.id} value={c.name}>
                {c.name}{c.status === 'Inactive' ? ' (Inactive)' : ''}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              void load(query, categoryFilter, e.target.value);
            }}
            className="px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
          >
            <option value="ALL">All Statuses</option>
            <option value="Pending Approval">Pending Approval</option>
            <option value="Approved">Approved</option>
            <option value="Rejected">Rejected</option>
          </select>
          <button
            type="button"
            onClick={() => void load(query, categoryFilter, statusFilter)}
            className="px-3 py-2 text-xs font-medium bg-slate-100 hover:bg-slate-200 rounded-lg"
          >
            Apply
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Export CSV</span>
          </button>
          {can('expenses.create') && (
            <button
              type="button"
              onClick={openNewModal}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg text-xs font-semibold"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Record Expense</span>
            </button>
          )}
        </div>
      </div>

      {/* Category Breakdown Summary */}
      {(data?.categorySummary.length ?? 0) > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 no-print">
          {data?.categorySummary.map((cs) => (
            <div key={cs.category} className="bg-white border border-slate-200 rounded-xl p-3">
              <div className="text-[11px] text-slate-500 truncate">{cs.category}</div>
              <div className="font-mono font-bold text-sm text-slate-900 mt-1 tabular-nums">
                {formatBdt(cs.totalPaisa)}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Expenses Ledger */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden no-print">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-3 px-4 font-semibold">Voucher #</th>
                <th className="py-3 px-4 font-semibold">Date &amp; Category</th>
                <th className="py-3 px-4 font-semibold">Paid To &amp; Description</th>
                <th className="py-3 px-4 font-semibold">Method</th>
                <th className="py-3 px-4 font-semibold text-right">Amount</th>
                <th className="py-3 px-4 font-semibold">Status</th>
                <th className="py-3 px-4 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(data?.expenses ?? []).map((exp) => (
                <tr key={exp.id} className="hover:bg-slate-50/70">
                  <td className="py-3 px-4 font-mono font-bold text-slate-900">
                    {exp.voucherNumber}
                    <div className="text-[11px] font-normal text-slate-500">{exp.expenseCode}</div>
                  </td>
                  <td className="py-3 px-4">
                    <div className="font-semibold text-slate-900">{exp.category}</div>
                    <div className="text-[11px] text-slate-500 font-mono">{exp.expenseDate}</div>
                  </td>
                  <td className="py-3 px-4">
                    <div className="font-semibold text-slate-900">{exp.paidTo}</div>
                    <div className="text-[11px] text-slate-600 max-w-xs truncate">{exp.description}</div>
                  </td>
                  <td className="py-3 px-4 text-slate-700">{exp.paymentMethod}</td>
                  <td className="py-3 px-4 text-right font-mono font-bold text-slate-900 tabular-nums">
                    {formatBdt(exp.amountPaisa)}
                  </td>
                  <td className="py-3 px-4">
                    <span
                      className={`font-semibold ${
                        exp.status === 'Approved'
                          ? 'text-emerald-700'
                          : exp.status === 'Rejected'
                            ? 'text-[#DC2626]'
                            : 'text-amber-700'
                      }`}
                    >
                      {exp.status}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      {exp.status !== 'Approved' && can('expenses.edit') && (
                        <button
                          type="button"
                          onClick={() => openEditModal(exp)}
                          className="px-2 py-1 border border-slate-300 rounded text-slate-700 hover:bg-slate-50"
                        >
                          {exp.status === 'Rejected' ? 'Edit & Resubmit' : 'Edit'}
                        </button>
                      )}
                      {exp.status === 'Pending Approval' && can('expenses.approve') && (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleApprove(exp)}
                            className="inline-flex items-center gap-1 px-2 py-1 bg-emerald-600 text-white rounded font-semibold"
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            <span>Approve</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setModalError('');
                              setRejectTarget(exp);
                              setRejectReason('');
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 border border-red-300 text-[#DC2626] rounded font-semibold"
                          >
                            <XCircle className="w-3 h-3" />
                            <span>Reject</span>
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => setVoucherExpense(exp)}
                        className="inline-flex items-center gap-1 px-2 py-1 border border-slate-300 rounded text-slate-700 hover:bg-slate-50"
                      >
                        <Receipt className="w-3 h-3" />
                        <span>Voucher</span>
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {(data?.expenses ?? []).length === 0 && (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-500">
                    No expense vouchers match the selected filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Create / Edit Expense Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 no-print">
          <div className="bg-white rounded-2xl max-w-lg w-full border border-slate-200 shadow-xl p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">
                {editingExpense ? `Edit ${editingExpense.voucherNumber}` : 'Record Clinic Expense'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setShowCreateModal(false);
                  setModalError('');
                }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSubmit} className="space-y-3">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              {editingExpense?.status === 'Rejected' && (
                <div className="bg-amber-50 border border-amber-200 text-amber-900 px-3 py-2 rounded-lg text-xs">
                  Saving changes will resubmit this rejected voucher as <strong>Pending Approval</strong>.
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">Expense Date *</label>
                  <input
                    type="date"
                    required
                    value={form.expenseDate}
                    onChange={(e) => setForm((f) => ({ ...f, expenseDate: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Category *</label>
                  <select
                    required
                    value={form.categoryId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      const cat = selectableCategories.find((c) => c.id === nextId);
                      setForm((f) => ({
                        ...f,
                        categoryId: nextId,
                        category: cat?.name ?? f.category,
                      }));
                    }}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Select category...</option>
                    {selectableCategories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}{c.status === 'Inactive' ? ' (Inactive)' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">Amount (BDT ৳) *</label>
                  <input
                    type="number"
                    min={1}
                    step="0.01"
                    required
                    value={form.amountBdt}
                    onChange={(e) => setForm((f) => ({ ...f, amountBdt: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Payment Method *</label>
                  <select
                    value={form.paymentMethod}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, paymentMethod: e.target.value as PaymentMethod }))
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    {METHODS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">Paid To (Payee) *</label>
                <input
                  type="text"
                  required
                  value={form.paidTo}
                  onChange={(e) => setForm((f) => ({ ...f, paidTo: e.target.value }))}
                  placeholder="Vendor, staff member, landlord, or consultant"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Description *</label>
                <textarea
                  rows={2}
                  required
                  value={form.description}
                  onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">Bill / Invoice Reference</label>
                <input
                  type="text"
                  value={form.reference}
                  onChange={(e) => setForm((f) => ({ ...f, reference: e.target.value }))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowCreateModal(false);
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
                  {editingExpense?.status === 'Rejected' ? 'Save & Resubmit' : 'Save Expense'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reject Modal */}
      {rejectTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 no-print">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-xl p-5 space-y-3 text-xs">
            <h3 className="font-display text-base font-bold text-slate-900">
              Reject {rejectTarget.voucherNumber}
            </h3>
            <form onSubmit={handleReject} className="space-y-3">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              <textarea
                rows={3}
                required
                minLength={5}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="Rejection reason..."
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setRejectTarget(null);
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
                  Reject
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Printable Expense Voucher Modal */}
      {voucherExpense && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-xl w-full border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between no-print">
              <span className="text-xs font-semibold text-slate-600">
                Expense Voucher — {voucherExpense.voucherNumber}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#DC2626] text-white rounded-lg text-xs font-semibold"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print Voucher</span>
                </button>
                <button
                  type="button"
                  onClick={() => setVoucherExpense(null)}
                  className="p-1 text-slate-500"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            <div className="p-7 space-y-4 text-xs">
              <div className="flex items-center justify-between gap-4 border-b-2 border-[#DC2626] pb-3.5">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-16 h-16 sm:w-20 sm:h-20 p-1 rounded-lg border border-slate-200 bg-white flex items-center justify-center shrink-0">
                    <img
                      src={OFFICIAL_CLINIC_LOGO_URL}
                      alt="LID Heart Center Official Logo"
                      className="w-full h-full object-contain select-none"
                    />
                  </div>
                  <div className="min-w-0">
                    <div className="font-display text-lg font-bold text-[#DC2626]">LID Heart Center</div>
                    <div className="text-slate-600">Nawab Sirajuddaula Road, Chattogram</div>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="font-bold uppercase">Payment Voucher</div>
                  <div className="font-mono font-bold">{voucherExpense.voucherNumber}</div>
                  <div className="text-slate-500">{voucherExpense.expenseDate}</div>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3 bg-slate-50 p-3 rounded-lg border border-slate-200">
                <div>
                  <span className="text-slate-500">Paid To:</span>{' '}
                  <strong>{voucherExpense.paidTo}</strong>
                </div>
                <div>
                  <span className="text-slate-500">Category:</span>{' '}
                  <strong>{voucherExpense.category}</strong>
                </div>
                <div>
                  <span className="text-slate-500">Method:</span> {voucherExpense.paymentMethod}
                </div>
                <div>
                  <span className="text-slate-500">Status:</span>{' '}
                  <strong>{voucherExpense.status}</strong>
                </div>
              </div>
              <div>
                <div className="text-slate-500 mb-1">Particulars / Description</div>
                <div className="p-3 border border-slate-200 rounded-lg">{voucherExpense.description}</div>
              </div>
              <div className="flex justify-between items-center p-3 bg-slate-50 rounded-lg border border-slate-200">
                <span>
                  Amount in Words: <strong>{numberToWordsBDT(voucherExpense.amountPaisa)}</strong>
                </span>
                <span className="font-mono text-base font-bold">
                  {formatBdt(voucherExpense.amountPaisa)}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-8 pt-8 text-center">
                <div className="border-t border-slate-300 pt-2">
                  <div className="font-semibold">{voucherExpense.recordedByName}</div>
                  <div className="text-[11px] text-slate-500">Prepared By</div>
                </div>
                <div className="border-t border-slate-300 pt-2">
                  <div className="font-semibold">
                    {voucherExpense.approvedByName ?? 'Pending Approval'}
                  </div>
                  <div className="text-[11px] text-slate-500">Approved By</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
