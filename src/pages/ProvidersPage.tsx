import { useEffect, useState, type FormEvent } from 'react';
import { Building2, Edit3, Plus, Smartphone, Trash2, X } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import type { BankProvider, MfsProvider, ProviderStatus } from '../shared/types.ts';

interface ProvidersPayload {
  banks: BankProvider[];
  mfs: MfsProvider[];
  referencedBankIds: string[];
  referencedMfsIds: string[];
}

export function ProvidersPage() {
  const { can } = useAuth();
  const [data, setData] = useState<ProvidersPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [feedback, setFeedback] = useState('');

  const [showBankModal, setShowBankModal] = useState(false);
  const [showMfsModal, setShowMfsModal] = useState(false);
  const [editingBank, setEditingBank] = useState<BankProvider | null>(null);
  const [editingMfs, setEditingMfs] = useState<MfsProvider | null>(null);

  const [bankForm, setBankForm] = useState({
    bankName: '',
    accountName: 'LID Heart Center',
    accountNumber: '',
    branch: 'Chawkbazar Branch, Chattogram',
    routingNumber: '',
    accountType: 'Current Account',
    status: 'Active' as ProviderStatus,
    notes: '',
  });

  const [mfsForm, setMfsForm] = useState({
    providerName: '',
    accountName: 'LID Heart Center',
    accountNumber: '',
    accountType: 'Merchant',
    status: 'Active' as ProviderStatus,
    notes: '',
  });

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<ProvidersPayload>('/api/providers');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load payment providers.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const openAddBankModal = () => {
    setEditingBank(null);
    setModalError('');
    setBankForm({
      bankName: '',
      accountName: 'LID Heart Center',
      accountNumber: '',
      branch: 'Chawkbazar Branch, Chattogram',
      routingNumber: '',
      accountType: 'Current Account',
      status: 'Active',
      notes: '',
    });
    setShowBankModal(true);
  };

  const openEditBankModal = (b: BankProvider) => {
    setEditingBank(b);
    setModalError('');
    setBankForm({
      bankName: b.bankName,
      accountName: b.accountName,
      accountNumber: '',
      branch: b.branch,
      routingNumber: b.routingNumber,
      accountType: b.accountType,
      status: b.status,
      notes: b.notes,
    });
    setShowBankModal(true);
  };

  const openAddMfsModal = () => {
    setEditingMfs(null);
    setModalError('');
    setMfsForm({
      providerName: '',
      accountName: 'LID Heart Center',
      accountNumber: '',
      accountType: 'Merchant',
      status: 'Active',
      notes: '',
    });
    setShowMfsModal(true);
  };

  const openEditMfsModal = (m: MfsProvider) => {
    setEditingMfs(m);
    setModalError('');
    setMfsForm({
      providerName: m.providerName,
      accountName: m.accountName,
      accountNumber: '',
      accountType: m.accountType,
      status: m.status,
      notes: m.notes,
    });
    setShowMfsModal(true);
  };

  const handleAddBank = async (e: FormEvent) => {
    e.preventDefault();
    setModalError('');
    try {
      if (editingBank) {
        const { accountNumber, ...rest } = bankForm;
        const payload = accountNumber.trim() ? bankForm : rest;
        await apiFetch(`/api/providers/banks/${editingBank.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setFeedback(`Updated bank provider ${bankForm.bankName}.`);
      } else {
        await apiFetch('/api/providers/banks', {
          method: 'POST',
          body: JSON.stringify(bankForm),
        });
        setFeedback('Added clinic Bank provider.');
      }
      setShowBankModal(false);
      setEditingBank(null);
      setBankForm({ ...bankForm, bankName: '', accountNumber: '', routingNumber: '', notes: '' });
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to save bank provider.');
    }
  };

  const handleAddMfs = async (e: FormEvent) => {
    e.preventDefault();
    setModalError('');
    try {
      if (editingMfs) {
        const { accountNumber, ...rest } = mfsForm;
        const payload = accountNumber.trim() ? mfsForm : rest;
        await apiFetch(`/api/providers/mfs/${editingMfs.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setFeedback(`Updated MFS provider ${mfsForm.providerName}.`);
      } else {
        await apiFetch('/api/providers/mfs', {
          method: 'POST',
          body: JSON.stringify(mfsForm),
        });
        setFeedback('Added clinic MFS provider.');
      }
      setShowMfsModal(false);
      setEditingMfs(null);
      setMfsForm({ ...mfsForm, providerName: '', accountNumber: '', notes: '' });
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to save MFS provider.');
    }
  };

  const toggleBankStatus = async (b: BankProvider) => {
    setError('');
    try {
      const next: ProviderStatus = b.status === 'Active' ? 'Inactive' : 'Active';
      await apiFetch(`/api/providers/banks/${b.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: next }),
      });
      setFeedback(`${b.bankName} set to ${next}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update bank provider.');
    }
  };

  const toggleMfsStatus = async (m: MfsProvider) => {
    setError('');
    try {
      const next: ProviderStatus = m.status === 'Active' ? 'Inactive' : 'Active';
      await apiFetch(`/api/providers/mfs/${m.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: next }),
      });
      setFeedback(`${m.providerName} set to ${next}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update MFS provider.');
    }
  };

  const handleDeleteBank = async (b: BankProvider) => {
    setError('');
    try {
      await apiFetch(`/api/providers/banks/${b.id}`, { method: 'DELETE' });
      setFeedback(`Deleted unused bank provider ${b.bankName}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete bank provider.');
    }
  };

  const handleDeleteMfs = async (m: MfsProvider) => {
    setError('');
    try {
      await apiFetch(`/api/providers/mfs/${m.id}`, { method: 'DELETE' });
      setFeedback(`Deleted unused MFS provider ${m.providerName}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete MFS provider.');
    }
  };

  if (loading && !data) {
    return <div className="p-8 text-sm text-slate-500">Loading dynamic payment providers...</div>;
  }

  return (
    <div className="space-y-6">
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

      <div className="bg-white border border-slate-200 rounded-xl p-4 text-xs text-slate-600">
        Only <strong>Active</strong> Bank accounts and Mobile Financial Service (MFS) wallets configured here appear inside the Payments dropdown. Account numbers are automatically masked in storage and logs; historical payments preserve immutable provider snapshots even if a provider is deactivated later.
      </div>

      {/* Bank Accounts Section */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <h2 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
            <Building2 className="w-4 h-4 text-[#DC2626]" aria-hidden="true" />
            <span>Dynamic Bank Providers ({data?.banks.length ?? 0})</span>
          </h2>
          {can('providers.manage') && (
            <button
              type="button"
              onClick={openAddBankModal}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg text-xs font-semibold"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Add Bank Account</span>
            </button>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-3 px-4 font-semibold">Code</th>
                <th className="py-3 px-4 font-semibold">Bank &amp; Branch</th>
                <th className="py-3 px-4 font-semibold">Account Name</th>
                <th className="py-3 px-4 font-semibold">Masked Account #</th>
                <th className="py-3 px-4 font-semibold">Type / Routing</th>
                <th className="py-3 px-4 font-semibold">Status</th>
                <th className="py-3 px-4 font-semibold text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(data?.banks ?? []).map((b) => (
                <tr key={b.id} className="hover:bg-slate-50/70">
                  <td className="py-3 px-4 font-mono font-bold text-slate-700">{b.bankCode}</td>
                  <td className="py-3 px-4">
                    <div className="font-semibold text-slate-900">{b.bankName}</div>
                    <div className="text-[11px] text-slate-500">{b.branch}</div>
                  </td>
                  <td className="py-3 px-4 text-slate-700">{b.accountName}</td>
                  <td className="py-3 px-4 font-mono text-slate-900">{b.maskedAccountNumber}</td>
                  <td className="py-3 px-4 text-slate-600">
                    {b.accountType} {b.routingNumber ? `· ${b.routingNumber}` : ''}
                  </td>
                  <td className="py-3 px-4">
                    <span className={`font-semibold ${b.status === 'Active' ? 'text-emerald-700' : 'text-slate-500'}`}>
                      {b.status}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-right">
                    {can('providers.manage') && (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditBankModal(b)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded-md hover:bg-slate-50 font-medium text-slate-700"
                        >
                          <Edit3 className="w-3 h-3" aria-hidden="true" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void toggleBankStatus(b)}
                          className="px-2.5 py-1 border border-slate-300 rounded-md hover:bg-slate-50 font-medium text-slate-700"
                        >
                          {b.status === 'Active' ? 'Deactivate' : 'Activate'}
                        </button>
                        {!(data?.referencedBankIds ?? []).includes(b.id) && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteBank(b)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-red-200 text-[#DC2626] rounded-md hover:bg-red-50 font-medium"
                          >
                            <Trash2 className="w-3 h-3" aria-hidden="true" />
                            <span>Delete</span>
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
              {(data?.banks ?? []).length === 0 && (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-slate-500">
                    No bank accounts configured yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* MFS Providers Section */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <h2 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
            <Smartphone className="w-4 h-4 text-[#DC2626]" aria-hidden="true" />
            <span>Dynamic MFS Providers ({data?.mfs.length ?? 0})</span>
          </h2>
          {can('providers.manage') && (
            <button
              type="button"
              onClick={openAddMfsModal}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg text-xs font-semibold"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Add MFS Provider</span>
            </button>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-3 px-4 font-semibold">Code</th>
                <th className="py-3 px-4 font-semibold">Provider Name</th>
                <th className="py-3 px-4 font-semibold">Account Holder</th>
                <th className="py-3 px-4 font-semibold">Masked Number</th>
                <th className="py-3 px-4 font-semibold">Wallet Type</th>
                <th className="py-3 px-4 font-semibold">Status</th>
                <th className="py-3 px-4 font-semibold text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(data?.mfs ?? []).map((m) => (
                <tr key={m.id} className="hover:bg-slate-50/70">
                  <td className="py-3 px-4 font-mono font-bold text-slate-700">{m.providerCode}</td>
                  <td className="py-3 px-4 font-semibold text-slate-900">{m.providerName}</td>
                  <td className="py-3 px-4 text-slate-700">{m.accountName}</td>
                  <td className="py-3 px-4 font-mono text-slate-900">{m.maskedAccountNumber}</td>
                  <td className="py-3 px-4 text-slate-600">{m.accountType}</td>
                  <td className="py-3 px-4">
                    <span className={`font-semibold ${m.status === 'Active' ? 'text-emerald-700' : 'text-slate-500'}`}>
                      {m.status}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-right">
                    {can('providers.manage') && (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditMfsModal(m)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded-md hover:bg-slate-50 font-medium text-slate-700"
                        >
                          <Edit3 className="w-3 h-3" aria-hidden="true" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void toggleMfsStatus(m)}
                          className="px-2.5 py-1 border border-slate-300 rounded-md hover:bg-slate-50 font-medium text-slate-700"
                        >
                          {m.status === 'Active' ? 'Deactivate' : 'Activate'}
                        </button>
                        {!(data?.referencedMfsIds ?? []).includes(m.id) && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteMfs(m)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-red-200 text-[#DC2626] rounded-md hover:bg-red-50 font-medium"
                          >
                            <Trash2 className="w-3 h-3" aria-hidden="true" />
                            <span>Delete</span>
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
              {(data?.mfs ?? []).length === 0 && (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-slate-500">
                    No MFS providers configured yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Add / Edit Bank Modal */}
      {showBankModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-xl p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">
                {editingBank ? `Edit ${editingBank.bankCode}` : 'Add Dynamic Bank Account'}
              </h3>
              <button type="button" onClick={() => { setShowBankModal(false); setEditingBank(null); setModalError(''); }}><X className="w-4 h-4" /></button>
            </div>
            <form onSubmit={handleAddBank} className="space-y-3">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              <div>
                <label className="block font-semibold mb-1">Bank Name *</label>
                <input type="text" required value={bankForm.bankName} onChange={(e) => setBankForm((f) => ({ ...f, bankName: e.target.value }))} placeholder="e.g. Dutch-Bangla Bank PLC" className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block font-semibold mb-1">Account Title *</label>
                <input type="text" required value={bankForm.accountName} onChange={(e) => setBankForm((f) => ({ ...f, accountName: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  Account Number (stored masked) {editingBank ? '(leave blank to keep existing)' : '*'}
                </label>
                <input
                  type="text"
                  required={!editingBank}
                  minLength={editingBank ? undefined : 4}
                  value={bankForm.accountNumber}
                  onChange={(e) => setBankForm((f) => ({ ...f, accountNumber: e.target.value }))}
                  placeholder={editingBank ? `Current: ${editingBank.maskedAccountNumber}` : 'e.g. 115110004421'}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Branch *</label>
                  <input type="text" required value={bankForm.branch} onChange={(e) => setBankForm((f) => ({ ...f, branch: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Account Type</label>
                  <input type="text" value={bankForm.accountType} onChange={(e) => setBankForm((f) => ({ ...f, accountType: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => { setShowBankModal(false); setEditingBank(null); setModalError(''); }} className="px-4 py-2 border border-slate-300 rounded-lg">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-[#DC2626] text-white rounded-lg font-semibold">
                  {editingBank ? 'Update Bank Account' : 'Save Bank Account'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add / Edit MFS Modal */}
      {showMfsModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-xl p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">
                {editingMfs ? `Edit ${editingMfs.providerCode}` : 'Add Dynamic MFS Provider'}
              </h3>
              <button type="button" onClick={() => { setShowMfsModal(false); setEditingMfs(null); setModalError(''); }}><X className="w-4 h-4" /></button>
            </div>
            <form onSubmit={handleAddMfs} className="space-y-3">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              <div>
                <label className="block font-semibold mb-1">MFS Provider Name *</label>
                <input type="text" required value={mfsForm.providerName} onChange={(e) => setMfsForm((f) => ({ ...f, providerName: e.target.value }))} placeholder="e.g. Rocket, Upay, bKash Merchant 2" className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block font-semibold mb-1">Account Holder Name *</label>
                <input type="text" required value={mfsForm.accountName} onChange={(e) => setMfsForm((f) => ({ ...f, accountName: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold mb-1">
                    Wallet Number {editingMfs ? '(optional)' : '*'}
                  </label>
                  <input
                    type="text"
                    required={!editingMfs}
                    minLength={editingMfs ? undefined : 6}
                    value={mfsForm.accountNumber}
                    onChange={(e) => setMfsForm((f) => ({ ...f, accountNumber: e.target.value }))}
                    placeholder={editingMfs ? editingMfs.maskedAccountNumber : '018XXXXXXXX'}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Wallet Type</label>
                  <select value={mfsForm.accountType} onChange={(e) => setMfsForm((f) => ({ ...f, accountType: e.target.value }))} className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white">
                    <option value="Merchant">Merchant</option>
                    <option value="Personal">Personal</option>
                    <option value="Agent">Agent</option>
                  </select>
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => { setShowMfsModal(false); setEditingMfs(null); setModalError(''); }} className="px-4 py-2 border border-slate-300 rounded-lg">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-[#DC2626] text-white rounded-lg font-semibold">
                  {editingMfs ? 'Update MFS Provider' : 'Save MFS Provider'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
