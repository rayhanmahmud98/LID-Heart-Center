import { useState, type FormEvent } from 'react';
import { AlertCircle, KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { ClinicLogo } from '../components/ClinicLogo.tsx';

export function LoginPage() {
  const { bootstrap, login, demoLogin, claimMainAdmin } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [claimPassword, setClaimPassword] = useState('');
  const [claimConfirm, setClaimConfirm] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await login(email, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleClaim = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (claimPassword.length < 8) {
      setError('Owner password must be at least 8 characters.');
      return;
    }
    if (claimPassword !== claimConfirm) {
      setError('Passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      await claimMainAdmin(claimPassword);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to configure owner password.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDemoSignIn = async (userId: string) => {
    setError('');
    setSubmitting(true);
    try {
      await demoLogin(userId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start demo session.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center py-10 px-4 sm:px-6 lg:px-8">
      <div className="max-w-4xl w-full mx-auto grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left Info & Auth Card */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 sm:p-8 flex flex-col justify-between">
          <div>
            <ClinicLogo variant="login" />
            <div className="mt-6">
              <h1 className="font-display text-2xl font-bold text-slate-900">
                Clinic ERP &amp; EECP Management
              </h1>
              <p className="mt-1.5 text-sm text-slate-600">
                Nawab Sirajuddaula Road, Chattogram, Bangladesh · EECP Therapy, Detox Medicine &amp; Diet Card
              </p>
            </div>

            {error && (
              <div
                role="alert"
                className="mt-5 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800 flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {bootstrap?.needsInitialClaim ? (
              <form onSubmit={handleClaim} className="mt-6 space-y-4">
                <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700">
                  <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                    <KeyRound className="w-4 h-4 text-[#DC2626]" />
                    First-Run Super Admin Setup
                  </div>
                  <p className="mt-1">
                    Set the clinic owner password for <strong>owner@lidheartcenter.com</strong>. Once set, this setup screen locks automatically.
                  </p>
                </div>

                <div>
                  <label htmlFor="claim-pw" className="block text-xs font-medium text-slate-700 mb-1">
                    Super Admin Password (min 8 chars)
                  </label>
                  <input
                    id="claim-pw"
                    type="password"
                    required
                    value={claimPassword}
                    onChange={(e) => setClaimPassword(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]"
                    placeholder="Enter owner password"
                  />
                </div>

                <div>
                  <label htmlFor="claim-pw-2" className="block text-xs font-medium text-slate-700 mb-1">
                    Confirm Password
                  </label>
                  <input
                    id="claim-pw-2"
                    type="password"
                    required
                    value={claimConfirm}
                    onChange={(e) => setClaimConfirm(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]"
                    placeholder="Re-enter password"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-2.5 px-4 bg-[#DC2626] hover:bg-red-700 text-white text-sm font-semibold rounded-lg transition-colors disabled:opacity-50"
                >
                  {submitting ? 'Configuring...' : 'Configure Owner Password & Enter ERP'}
                </button>
              </form>
            ) : (
              <form onSubmit={handleLogin} className="mt-6 space-y-4">
                <div>
                  <label htmlFor="login-email" className="block text-xs font-medium text-slate-700 mb-1">
                    Staff Email Address
                  </label>
                  <input
                    id="login-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]"
                    placeholder="name@lidheartcenter.com"
                  />
                </div>

                <div>
                  <label htmlFor="login-password" className="block text-xs font-medium text-slate-700 mb-1">
                    Password
                  </label>
                  <input
                    id="login-password"
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]"
                    placeholder="Enter your password"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-2.5 px-4 bg-[#DC2626] hover:bg-red-700 text-white text-sm font-semibold rounded-lg transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  <Lock className="w-4 h-4" />
                  <span>{submitting ? 'Signing in...' : 'Sign In to Clinic ERP'}</span>
                </button>
              </form>
            )}
          </div>

          <div className="mt-6 pt-4 border-t border-slate-200 text-xs text-slate-500 flex flex-wrap items-center justify-between gap-2">
            <span>
              Storage: {bootstrap?.storageStatus.mode === 'postgresql' ? 'PostgreSQL Connected' : 'Ephemeral Preview Memory (PostgreSQL not connected)'}
            </span>
            <span>Currency: BDT (৳) · Asia/Dhaka</span>
          </div>
        </div>

        {/* Right Demo Role Switcher (only rendered in Demo mode) */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 flex flex-col">
          <div className="flex items-center gap-2 text-slate-900 font-display font-bold text-base">
            <ShieldCheck className="w-5 h-5 text-[#DC2626]" />
            <span>Demo Environment Access</span>
          </div>
          <p className="mt-1 text-xs text-slate-600">
            {bootstrap?.environmentMode === 'demo'
              ? 'Select a clinic staff role below to evaluate RBAC permissions, clinical workflows, and manual payment verification.'
              : 'Demo quick sign-in is disabled in production mode.'}
          </p>

          {bootstrap?.environmentMode === 'demo' && (
            <div className="mt-4 space-y-2 flex-1 overflow-y-auto">
              {bootstrap.demoAccounts.map((acc) => (
                <button
                  key={acc.id}
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleDemoSignIn(acc.id)}
                  className="w-full text-left px-3.5 py-2.5 rounded-lg border border-slate-200 hover:border-[#DC2626] hover:bg-red-50/40 transition-colors flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-900 truncate">{acc.name}</div>
                    <div className="text-xs text-slate-500 truncate">
                      {acc.roleLabel}
                      {acc.role === 'EMPLOYEE' && acc.legacyRole
                        ? ` (${acc.legacyRole.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())})`
                        : ''}{' '}
                      · {acc.email}
                    </div>
                  </div>
                  <span className="text-xs font-semibold text-[#DC2626] shrink-0">Enter</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
