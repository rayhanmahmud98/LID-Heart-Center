import { useState, type FormEvent } from 'react';
import { AlertCircle, CheckCircle2, Eye, EyeOff, KeyRound, Lock } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { ClinicLogo } from '../components/ClinicLogo.tsx';
import { evaluatePasswordStrength, validateNewPasswordPolicy } from '../shared/profileRules.ts';

function PasswordStrengthBar({ password }: { password: string }) {
  if (!password) return null;
  const strength = evaluatePasswordStrength(password);
  const meetsPolicy =
    strength.checks.minLength &&
    strength.checks.hasUpper &&
    strength.checks.hasLower &&
    strength.checks.hasNumber;
  return (
    <div className="mt-1.5 space-y-1">
      <div className="flex gap-1">
        {[1, 2, 3, 4].map((level) => (
          <div
            key={level}
            className={`h-1 flex-1 rounded-full ${
              strength.score >= level
                ? level <= 1
                  ? 'bg-red-500'
                  : level === 2
                    ? 'bg-amber-500'
                    : level === 3
                      ? 'bg-blue-500'
                      : 'bg-emerald-600'
                : 'bg-slate-200'
            }`}
          />
        ))}
      </div>
      <div className="text-[11px] text-slate-600 flex items-center justify-between">
        <span>Strength: {strength.label}</span>
        {meetsPolicy ? (
          <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
            <CheckCircle2 className="w-3 h-3" /> Meets policy
          </span>
        ) : (
          <span className="text-slate-500">Use upper, lower, number &amp; 8+ chars</span>
        )}
      </div>
    </div>
  );
}

export function LoginPage() {
  const { bootstrap, login, setupSuperAdmin } = useAuth();

  // Normal login state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);

  // First-run Super Admin setup state
  const [setupEmail, setSetupEmail] = useState('');
  const [setupName, setSetupName] = useState('');
  const [setupPassword, setSetupPassword] = useState('');
  const [setupConfirm, setSetupConfirm] = useState('');
  const [showSetupPassword, setShowSetupPassword] = useState(false);
  const [showSetupConfirm, setShowSetupConfirm] = useState(false);

  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const dbUnavailable = Boolean(
    bootstrap?.serviceUnavailable ||
      (bootstrap?.storageStatus.mode === 'postgresql' &&
        !bootstrap?.storageStatus.postgresConnected),
  );

  const runtimeEnv = bootstrap?.storageStatus.runtimeEnvironment;
  const envLabel = runtimeEnv ? runtimeEnv.toUpperCase() : 'CHECKING';

  const storageLabel =
    bootstrap?.storageStatus.mode === 'postgresql'
      ? bootstrap.storageStatus.postgresConnected
        ? 'PostgreSQL Connected'
        : 'PostgreSQL Unavailable'
      : runtimeEnv === 'preview'
        ? 'Temporary Preview Memory'
        : 'Local Development Storage';

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    if (dbUnavailable) return;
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

  const handleSetup = async (e: FormEvent) => {
    e.preventDefault();
    if (dbUnavailable) return;
    setError('');

    const normalizedEmail = setupEmail.trim().toLowerCase();
    if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      setError('Enter a valid email address for the Super Admin account.');
      return;
    }
    const policyError = validateNewPasswordPolicy(setupPassword);
    if (policyError) {
      setError(policyError);
      return;
    }
    if (setupPassword !== setupConfirm) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      await setupSuperAdmin({
        email: normalizedEmail,
        name: setupName.trim() || undefined,
        password: setupPassword,
        confirmPassword: setupConfirm,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create Super Admin account.');
    } finally {
      setSubmitting(false);
    }
  };

  const isSetupFlow = Boolean(bootstrap?.needsInitialClaim && !dbUnavailable);

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center py-10 px-4 sm:px-6 lg:px-8">
      <div className="max-w-lg w-full mx-auto">
        <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 flex flex-col justify-between shadow-sm">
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

            {dbUnavailable && (
              <div
                role="alert"
                className="mt-5 p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-900 flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>
                  {bootstrap?.error ??
                    'Production database unavailable. Contact your system administrator.'}
                </span>
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="mt-5 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800 flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {isSetupFlow ? (
              <form onSubmit={handleSetup} className="mt-6 space-y-4">
                <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700">
                  <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                    <KeyRound className="w-4 h-4 text-[#DC2626]" />
                    First-Run Super Admin Setup
                  </div>
                  <p className="mt-1">
                    Register the clinic owner email and password. Once created, this setup screen locks permanently.
                  </p>
                </div>

                <div>
                  <label htmlFor="setup-email" className="block text-xs font-medium text-slate-700 mb-1">
                    Super Admin Email Address *
                  </label>
                  <input
                    id="setup-email"
                    type="email"
                    required
                    autoComplete="email"
                    value={setupEmail}
                    onChange={(e) => setSetupEmail(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]"
                    placeholder="owner@yourdomain.com"
                  />
                </div>

                <div>
                  <label htmlFor="setup-name" className="block text-xs font-medium text-slate-700 mb-1">
                    Full Name (optional)
                  </label>
                  <input
                    id="setup-name"
                    type="text"
                    autoComplete="name"
                    value={setupName}
                    onChange={(e) => setSetupName(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]"
                    placeholder="Clinic Owner / Director Name"
                  />
                </div>

                <div>
                  <label htmlFor="claim-pw" className="block text-xs font-medium text-slate-700 mb-1">
                    Super Admin Password *
                  </label>
                  <div className="relative">
                    <input
                      id="claim-pw"
                      type={showSetupPassword ? 'text' : 'password'}
                      required
                      autoComplete="new-password"
                      value={setupPassword}
                      onChange={(e) => setSetupPassword(e.target.value)}
                      className="w-full pl-3 pr-10 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]"
                      placeholder="Min 8 chars, upper, lower & number"
                    />
                    <button
                      type="button"
                      aria-label={showSetupPassword ? 'Hide password' : 'Show password'}
                      onClick={() => setShowSetupPassword((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 focus:outline-none focus:text-slate-700"
                    >
                      {showSetupPassword ? (
                        <EyeOff className="w-4 h-4" aria-hidden="true" />
                      ) : (
                        <Eye className="w-4 h-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                  <PasswordStrengthBar password={setupPassword} />
                </div>

                <div>
                  <label htmlFor="claim-pw-2" className="block text-xs font-medium text-slate-700 mb-1">
                    Confirm Password *
                  </label>
                  <div className="relative">
                    <input
                      id="claim-pw-2"
                      type={showSetupConfirm ? 'text' : 'password'}
                      required
                      autoComplete="new-password"
                      value={setupConfirm}
                      onChange={(e) => setSetupConfirm(e.target.value)}
                      className="w-full pl-3 pr-10 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]"
                      placeholder="Re-enter password"
                    />
                    <button
                      type="button"
                      aria-label={showSetupConfirm ? 'Hide password' : 'Show password'}
                      onClick={() => setShowSetupConfirm((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 focus:outline-none focus:text-slate-700"
                    >
                      {showSetupConfirm ? (
                        <EyeOff className="w-4 h-4" aria-hidden="true" />
                      ) : (
                        <Eye className="w-4 h-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-2.5 px-4 bg-[#DC2626] hover:bg-red-700 text-white text-sm font-semibold rounded-lg transition-colors disabled:opacity-50"
                >
                  {submitting ? 'Creating Account...' : 'Create Super Admin Account'}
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
                    autoComplete="email"
                    disabled={dbUnavailable}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626] disabled:bg-slate-100 disabled:text-slate-500"
                    placeholder="name@lidheartcenter.com"
                  />
                </div>

                <div>
                  <label htmlFor="login-password" className="block text-xs font-medium text-slate-700 mb-1">
                    Password
                  </label>
                  <div className="relative">
                    <input
                      id="login-password"
                      type={showLoginPassword ? 'text' : 'password'}
                      required
                      autoComplete="current-password"
                      disabled={dbUnavailable}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full pl-3 pr-10 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626] disabled:bg-slate-100 disabled:text-slate-500"
                      placeholder="Enter your password"
                    />
                    <button
                      type="button"
                      disabled={dbUnavailable}
                      aria-label={showLoginPassword ? 'Hide password' : 'Show password'}
                      onClick={() => setShowLoginPassword((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 focus:outline-none focus:text-slate-700 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {showLoginPassword ? (
                        <EyeOff className="w-4 h-4" aria-hidden="true" />
                      ) : (
                        <Eye className="w-4 h-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                  <p className="mt-1.5 text-[11px] text-slate-500">
                    Forgot your password? Staff should contact an administrator. Clinic Owner recovery is performed securely from the server.
                  </p>
                </div>

                <button
                  type="submit"
                  disabled={submitting || dbUnavailable}
                  className="w-full py-2.5 px-4 bg-[#DC2626] hover:bg-red-700 text-white text-sm font-semibold rounded-lg transition-colors flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Lock className="w-4 h-4" />
                  <span>{submitting ? 'Signing in...' : 'Sign In to Clinic ERP'}</span>
                </button>
              </form>
            )}
          </div>

          <div className="mt-6 pt-4 border-t border-slate-200 text-xs text-slate-500 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>Environment: {envLabel}</span>
              <span>Storage: {storageLabel}</span>
            </div>
            <span>Currency: BDT (৳) · Asia/Dhaka</span>
          </div>
        </div>
      </div>
    </div>
  );
}
