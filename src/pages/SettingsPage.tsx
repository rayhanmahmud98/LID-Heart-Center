import { useEffect, useState, type FormEvent } from 'react';
import { Database, HardDriveDownload, RefreshCw, Save, Settings } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { useAuth, type StorageStatusInfo } from '../context/AuthContext.tsx';
import type { BackupRecord, ClinicSettings, DocumentPrintMode } from '../shared/types.ts';

interface SettingsPayload {
  settings: ClinicSettings;
  backups: BackupRecord[];
  storageStatus: StorageStatusInfo;
}

export function SettingsPage() {
  const { can, storageStatus } = useAuth();
  const canAccessSettings = can('settings.manage') || can('backup.manage');
  const [data, setData] = useState<SettingsPayload | null>(null);
  const [loading, setLoading] = useState(canAccessSettings);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [restorePhrase, setRestorePhrase] = useState('');

  const [form, setForm] = useState({
    clinicName: '',
    address: '',
    phone: '',
    email: '',
    operatingHoursStart: '09:00',
    operatingHoursEnd: '21:00',
    appointmentDurationMinutes: '60',
    patientIdPrefix: 'LHC-P',
    receiptPrefix: 'LHC-R',
    defaultPackageFeeBdt: '70000',
    sessionTimeoutMinutes: '480',
    enforceDuplicateTrxIdCheck: true,
    requireFollowUpReminderAlerts: true,
    backupRetentionDays: '365',
    logoUrl: '',
    voucherPrefix: 'VCH',
    receiptHeaderSubtitle: 'Non-Invasive Cardiology & EECP Center',
    receiptFooterText:
      'Thank you for your payment. Please keep this official cash receipt for your records.',
    voucherFooterText:
      'Official clinic disbursement voucher. Attach supporting bills/invoices to the Audit Copy.',
    defaultPrintMode: 'a4-dual' as DocumentPrintMode,
    receiptSignatureLabel: 'Authorized Signature & Seal',
    voucherPreparedLabel: 'PREPARED BY',
    voucherReceivedLabel: 'RECEIVED BY',
    voucherApprovedLabel: 'APPROVED BY',
  });

  const load = async () => {
    if (!canAccessSettings) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<SettingsPayload>('/api/settings');
      setData(res);
      setForm({
        clinicName: res.settings.clinicName,
        address: res.settings.address,
        phone: res.settings.phone,
        email: res.settings.email,
        operatingHoursStart: res.settings.operatingHoursStart,
        operatingHoursEnd: res.settings.operatingHoursEnd,
        appointmentDurationMinutes: String(res.settings.appointmentDurationMinutes),
        patientIdPrefix: res.settings.patientIdPrefix,
        receiptPrefix: res.settings.receiptPrefix,
        defaultPackageFeeBdt: String(Math.round(res.settings.defaultPackageFeePaisa / 100)),
        sessionTimeoutMinutes: String(res.settings.sessionTimeoutMinutes),
        enforceDuplicateTrxIdCheck: res.settings.enforceDuplicateTrxIdCheck,
        requireFollowUpReminderAlerts: res.settings.requireFollowUpReminderAlerts,
        backupRetentionDays: String(res.settings.backupRetentionDays),
        logoUrl: res.settings.logoUrl ?? '',
        voucherPrefix: res.settings.voucherPrefix ?? 'VCH',
        receiptHeaderSubtitle:
          res.settings.receiptHeaderSubtitle ?? 'Non-Invasive Cardiology & EECP Center',
        receiptFooterText:
          res.settings.receiptFooterText ??
          'Thank you for your payment. Please keep this official cash receipt for your records.',
        voucherFooterText:
          res.settings.voucherFooterText ??
          'Official clinic disbursement voucher. Attach supporting bills/invoices to the Audit Copy.',
        defaultPrintMode: res.settings.defaultPrintMode ?? 'a4-dual',
        receiptSignatureLabel:
          res.settings.receiptSignatureLabel ?? 'Authorized Signature & Seal',
        voucherPreparedLabel: res.settings.voucherPreparedLabel ?? 'PREPARED BY',
        voucherReceivedLabel: res.settings.voucherReceivedLabel ?? 'RECEIVED BY',
        voucherApprovedLabel: res.settings.voucherApprovedLabel ?? 'APPROVED BY',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load clinic settings.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [canAccessSettings]);

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setFeedback('');
    try {
      await apiFetch('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          ...form,
          appointmentDurationMinutes: Number(form.appointmentDurationMinutes),
          defaultPackageFeeBdt: Number(form.defaultPackageFeeBdt),
          sessionTimeoutMinutes: Number(form.sessionTimeoutMinutes),
          backupRetentionDays: Number(form.backupRetentionDays),
        }),
      });
      setFeedback('Saved clinic configuration settings.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save settings.');
    }
  };

  const handleCreateBackup = async () => {
    setError('');
    setFeedback('');
    try {
      const res = await apiFetch<{ backup: BackupRecord }>('/api/settings/backups', {
        method: 'POST',
      });
      setFeedback(`Created verified backup ${res.backup.backupCode} (SHA-256: ${res.backup.checksumSha256.slice(0, 12)}...).`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create backup.');
    }
  };

  const handleRestoreBackup = async (backupId: string) => {
    setError('');
    setFeedback('');
    try {
      const res = await apiFetch<{ restoredBackup: string }>(
        `/api/settings/backups/${backupId}/restore`,
        {
          method: 'POST',
          body: JSON.stringify({ confirmPhrase: restorePhrase }),
        },
      );
      setRestorePhrase('');
      setFeedback(`Restored database snapshot ${res.restoredBackup}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Restore failed.');
    }
  };

  if (loading && !data) {
    return <div className="p-8 text-sm text-slate-500">Loading clinic settings &amp; backup status...</div>;
  }

  const effectiveStorage = data?.storageStatus ?? storageStatus;
  const runtimeEnv = effectiveStorage?.runtimeEnvironment ?? 'development';
  const envBadgeLabel = runtimeEnv.toUpperCase();
  const isPg = effectiveStorage?.mode === 'postgresql';
  const isPgConnected = isPg && effectiveStorage?.postgresConnected;
  const isPreview = runtimeEnv === 'preview';
  const isDevMemory = runtimeEnv === 'development' && !isPg;
  const isProdUnavailable = runtimeEnv === 'production' && !isPgConnected;

  const storageHeading = isPg
    ? isPgConnected
      ? 'PostgreSQL Connected'
      : 'PostgreSQL Unavailable'
    : isPreview
      ? 'Temporary Preview Memory'
      : 'Local Development Storage';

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

      {/* Database & Environment Disclosure Card */}
      <section
        className={`border rounded-xl p-5 ${
          isPgConnected
            ? 'bg-emerald-50 border-emerald-200'
            : isProdUnavailable
              ? 'bg-red-50 border-red-200'
              : isPreview
                ? 'bg-slate-50 border-slate-200'
                : 'bg-amber-50 border-amber-200'
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 max-w-3xl">
            <h2 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
              <Database className="w-4 h-4 text-[#DC2626]" aria-hidden="true" />
              <span>Storage: {storageHeading}</span>
            </h2>
            <p className="text-xs text-slate-700 leading-relaxed">
              {isProdUnavailable
                ? 'Production database unavailable. Contact your system administrator.'
                : effectiveStorage?.notice}
            </p>
            {isDevMemory && (
              <p className="text-xs text-slate-700">
                To connect persistent local PostgreSQL, configure <code className="font-mono bg-white/80 px-1 rounded">DATABASE_URL</code> (or <code className="font-mono bg-white/80 px-1 rounded">PGHOST</code>, <code className="font-mono bg-white/80 px-1 rounded">PGDATABASE</code>, <code className="font-mono bg-white/80 px-1 rounded">PGUSER</code>, <code className="font-mono bg-white/80 px-1 rounded">PGPASSWORD</code>). Migrations <code className="font-mono bg-white/80 px-1 rounded">0001</code>–<code className="font-mono bg-white/80 px-1 rounded">0004</code> are applied automatically.
              </p>
            )}
          </div>
          <span className="text-xs font-mono font-bold px-2.5 py-1 rounded bg-white border border-slate-200">
            Environment: {envBadgeLabel}
          </span>
        </div>
      </section>

      {!canAccessSettings && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 text-xs text-slate-700">
          Administrative permission (<code className="font-mono bg-slate-100 px-1 rounded">settings.manage</code> or <code className="font-mono bg-slate-100 px-1 rounded">backup.manage</code>) is required to view or modify clinic configuration and database snapshots.
        </section>
      )}

      {/* Clinic Settings Form */}
      {canAccessSettings && (
      <section className="bg-white border border-slate-200 rounded-xl p-5">
        <h2 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2 mb-4">
          <Settings className="w-4 h-4 text-[#DC2626]" aria-hidden="true" />
          <span>Clinic Profile &amp; Operational Rules</span>
        </h2>

        <form onSubmit={handleSaveSettings} className="space-y-4 text-xs">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Clinic Name</label>
              <input type="text" required disabled={!can('settings.manage')} value={form.clinicName} onChange={(e) => setForm((f) => ({ ...f, clinicName: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg disabled:bg-slate-50" />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Clinic Address</label>
              <input type="text" required disabled={!can('settings.manage')} value={form.address} onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg disabled:bg-slate-50" />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Phone</label>
              <input type="text" required disabled={!can('settings.manage')} value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg disabled:bg-slate-50" />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Official Email</label>
              <input type="email" required disabled={!can('settings.manage')} value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} className="w-full px-3 py-2 border border-slate-300 rounded-lg disabled:bg-slate-50" />
            </div>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Open Time</label>
              <input type="time" required disabled={!can('settings.manage')} value={form.operatingHoursStart} onChange={(e) => setForm((f) => ({ ...f, operatingHoursStart: e.target.value }))} className="w-full px-2.5 py-2 border border-slate-300 rounded-lg disabled:bg-slate-50" />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Close Time</label>
              <input type="time" required disabled={!can('settings.manage')} value={form.operatingHoursEnd} onChange={(e) => setForm((f) => ({ ...f, operatingHoursEnd: e.target.value }))} className="w-full px-2.5 py-2 border border-slate-300 rounded-lg disabled:bg-slate-50" />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Slot Minutes</label>
              <input type="number" min={15} max={180} required disabled={!can('settings.manage')} value={form.appointmentDurationMinutes} onChange={(e) => setForm((f) => ({ ...f, appointmentDurationMinutes: e.target.value }))} className="w-full px-2.5 py-2 border border-slate-300 rounded-lg font-mono disabled:bg-slate-50" />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Default EECP Pkg (BDT)</label>
              <input type="number" min={0} required disabled={!can('settings.manage')} value={form.defaultPackageFeeBdt} onChange={(e) => setForm((f) => ({ ...f, defaultPackageFeeBdt: e.target.value }))} className="w-full px-2.5 py-2 border border-slate-300 rounded-lg font-mono disabled:bg-slate-50" />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Backup Retention (d)</label>
              <input type="number" min={7} required disabled={!can('settings.manage')} value={form.backupRetentionDays} onChange={(e) => setForm((f) => ({ ...f, backupRetentionDays: e.target.value }))} className="w-full px-2.5 py-2 border border-slate-300 rounded-lg font-mono disabled:bg-slate-50" />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Patient ID Prefix</label>
              <input type="text" required minLength={2} maxLength={12} disabled={!can('settings.manage')} value={form.patientIdPrefix} onChange={(e) => setForm((f) => ({ ...f, patientIdPrefix: e.target.value }))} className="w-full px-2.5 py-2 border border-slate-300 rounded-lg font-mono disabled:bg-slate-50" />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Receipt Prefix</label>
              <input type="text" required minLength={2} maxLength={12} disabled={!can('settings.manage')} value={form.receiptPrefix} onChange={(e) => setForm((f) => ({ ...f, receiptPrefix: e.target.value }))} className="w-full px-2.5 py-2 border border-slate-300 rounded-lg font-mono disabled:bg-slate-50" />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Session Timeout (min)</label>
              <input type="number" min={15} max={1440} required disabled={!can('settings.manage')} value={form.sessionTimeoutMinutes} onChange={(e) => setForm((f) => ({ ...f, sessionTimeoutMinutes: e.target.value }))} className="w-full px-2.5 py-2 border border-slate-300 rounded-lg font-mono disabled:bg-slate-50" />
            </div>
          </div>

          <div className="border-t border-slate-200 pt-4 space-y-3">
            <div>
              <h3 className="font-display text-xs font-bold uppercase tracking-wider text-slate-800">
                Receipt &amp; Voucher Branding / Print Configuration
              </h3>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Configure dynamic headers, logo, prefixes, footers, signature labels, and default print layout used by both Money Receipts and Expense Vouchers.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Voucher Prefix</label>
                <input
                  type="text"
                  minLength={2}
                  maxLength={15}
                  disabled={!can('settings.manage')}
                  value={form.voucherPrefix}
                  onChange={(e) => setForm((f) => ({ ...f, voucherPrefix: e.target.value }))}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded-lg font-mono disabled:bg-slate-50"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Default Print Layout</label>
                <select
                  disabled={!can('settings.manage')}
                  value={form.defaultPrintMode}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, defaultPrintMode: e.target.value as DocumentPrintMode }))
                  }
                  className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white disabled:bg-slate-50"
                >
                  <option value="a4-dual">A4 Landscape Dual-Copy (Default)</option>
                  <option value="a5-single">Individual A5 Portrait</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Logo URL (Optional)</label>
                <input
                  type="text"
                  disabled={!can('settings.manage')}
                  value={form.logoUrl}
                  onChange={(e) => setForm((f) => ({ ...f, logoUrl: e.target.value }))}
                  placeholder="/assets/... or https://..."
                  className="w-full px-2.5 py-2 border border-slate-300 rounded-lg disabled:bg-slate-50"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Document Header Subtitle</label>
                <input
                  type="text"
                  disabled={!can('settings.manage')}
                  value={form.receiptHeaderSubtitle}
                  onChange={(e) => setForm((f) => ({ ...f, receiptHeaderSubtitle: e.target.value }))}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded-lg disabled:bg-slate-50"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Receipt Signature &amp; Seal Label</label>
                <input
                  type="text"
                  disabled={!can('settings.manage')}
                  value={form.receiptSignatureLabel}
                  onChange={(e) => setForm((f) => ({ ...f, receiptSignatureLabel: e.target.value }))}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded-lg disabled:bg-slate-50"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Voucher Label 1</label>
                <input
                  type="text"
                  disabled={!can('settings.manage')}
                  value={form.voucherPreparedLabel}
                  onChange={(e) => setForm((f) => ({ ...f, voucherPreparedLabel: e.target.value }))}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded-lg disabled:bg-slate-50"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Voucher Label 2</label>
                <input
                  type="text"
                  disabled={!can('settings.manage')}
                  value={form.voucherReceivedLabel}
                  onChange={(e) => setForm((f) => ({ ...f, voucherReceivedLabel: e.target.value }))}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded-lg disabled:bg-slate-50"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Voucher Label 3</label>
                <input
                  type="text"
                  disabled={!can('settings.manage')}
                  value={form.voucherApprovedLabel}
                  onChange={(e) => setForm((f) => ({ ...f, voucherApprovedLabel: e.target.value }))}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded-lg disabled:bg-slate-50"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Money Receipt Footer Text</label>
                <textarea
                  rows={2}
                  disabled={!can('settings.manage')}
                  value={form.receiptFooterText}
                  onChange={(e) => setForm((f) => ({ ...f, receiptFooterText: e.target.value }))}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded-lg disabled:bg-slate-50"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Expense Voucher Footer Text</label>
                <textarea
                  rows={2}
                  disabled={!can('settings.manage')}
                  value={form.voucherFooterText}
                  onChange={(e) => setForm((f) => ({ ...f, voucherFooterText: e.target.value }))}
                  className="w-full px-2.5 py-2 border border-slate-300 rounded-lg disabled:bg-slate-50"
                />
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-5 pt-1">
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" disabled={!can('settings.manage')} checked={form.enforceDuplicateTrxIdCheck} onChange={(e) => setForm((f) => ({ ...f, enforceDuplicateTrxIdCheck: e.target.checked }))} />
              <span>Enforce duplicate Provider + External TrxID rejection</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" disabled={!can('settings.manage')} checked={form.requireFollowUpReminderAlerts} onChange={(e) => setForm((f) => ({ ...f, requireFollowUpReminderAlerts: e.target.checked }))} />
              <span>Enable seminar lead follow-up reminder alerts</span>
            </label>
          </div>

          {can('settings.manage') && (
            <div className="pt-2">
              <button type="submit" className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg font-semibold">
                <Save className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Save Clinic Settings</span>
              </button>
            </div>
          )}
        </form>
      </section>
      )}

      {/* Backups & Restore */}
      {can('backup.manage') && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
                <HardDriveDownload className="w-4 h-4 text-[#DC2626]" aria-hidden="true" />
                <span>Database Backup &amp; Verified Restore</span>
              </h2>
              <p className="text-xs text-slate-500">
                Manual snapshots include SHA-256 checksums. Restoring requires typing <code className="font-mono">CONFIRM RESTORE</code>.
              </p>
            </div>
            <button type="button" onClick={() => void handleCreateBackup()} className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-semibold">
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Create Manual Backup</span>
            </button>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <label className="font-semibold text-slate-700">Restore Confirmation Phrase:</label>
            <input
              type="text"
              value={restorePhrase}
              onChange={(e) => setRestorePhrase(e.target.value)}
              placeholder='Type "CONFIRM RESTORE"'
              className="px-3 py-1.5 border border-slate-300 rounded-lg font-mono w-56"
            />
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2.5 px-3 font-semibold">Backup Code</th>
                  <th className="py-2.5 px-3 font-semibold">Created</th>
                  <th className="py-2.5 px-3 font-semibold">Initiated By</th>
                  <th className="py-2.5 px-3 font-semibold">Checksum (SHA-256)</th>
                  <th className="py-2.5 px-3 font-semibold">Status</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(data?.backups ?? []).map((b) => (
                  <tr key={b.id}>
                    <td className="py-2.5 px-3 font-mono font-bold">{b.backupCode}</td>
                    <td className="py-2.5 px-3 font-mono text-slate-600">{b.createdAt.replace('T', ' ').slice(0, 16)}</td>
                    <td className="py-2.5 px-3">{b.createdByName}</td>
                    <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500">{b.checksumSha256.slice(0, 18)}...</td>
                    <td className="py-2.5 px-3 font-semibold text-emerald-700">{b.status}</td>
                    <td className="py-2.5 px-3 text-right">
                      <button
                        type="button"
                        onClick={() => void handleRestoreBackup(b.id)}
                        className="px-2.5 py-1 border border-slate-300 rounded hover:bg-slate-50 font-medium"
                      >
                        Restore Snapshot
                      </button>
                    </td>
                  </tr>
                ))}
                {(data?.backups ?? []).length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-500">
                      No manual backup snapshots created yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

    </div>
  );
}
