import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertCircle,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  MapPin,
  Pencil,
  Phone,
  RefreshCw,
  Shield,
  Trash2,
  Upload,
  User,
} from 'lucide-react';
import { UserAvatar } from '../components/UserAvatar.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { apiFetch } from '../lib/api.ts';
import {
  ALLOWED_PROFILE_PHOTO_MIMES,
  MAX_PROFILE_PHOTO_BYTES,
  PROFILE_GENDERS,
  evaluatePasswordStrength,
  normalizeEmail,
  validateNewPasswordPolicy,
  type ProfileGender,
} from '../shared/profileRules.ts';
import { ROLE_LABELS, toCanonicalRole } from '../shared/rbac.ts';
import type {
  ProfileActivityItem,
  UserProfileAccountInfo,
  UserProfilePayload,
  UserRecord,
} from '../shared/types.ts';
import { bdPhoneRegex, normalizeBdPhone } from '../shared/validation.ts';

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return 'Not recorded';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDateOnly(iso: string | null | undefined): string {
  if (!iso) return 'Not assigned';
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().slice(0, 10);
}

const ACTION_LABELS: Record<string, string> = {
  PROFILE_UPDATED: 'Profile Updated',
  PROFILE_EMAIL_CHANGED: 'Email Changed',
  PROFILE_PHONE_CHANGED: 'Phone Changed',
  PROFILE_PHOTO_UPDATED: 'Photo Updated',
  PROFILE_PHOTO_REMOVED: 'Photo Removed',
  PASSWORD_CHANGED: 'Password Changed',
  PASSWORD_CHANGE: 'Password Changed',
  LOGIN_SUCCESS: 'Sign In',
  LOGOUT: 'Sign Out',
  MAIN_ADMIN_CLAIM: 'Owner Password Claimed',
};

export function MyProfilePage() {
  const { user: authUser, syncUser, changePassword } = useAuth();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [accountInfo, setAccountInfo] = useState<UserProfileAccountInfo | null>(null);
  const [photoStorage, setPhotoStorage] = useState<UserProfilePayload['photoStorage'] | null>(null);
  const [activity, setActivity] = useState<ProfileActivityItem[]>([]);
  const [activityLoading, setActivityLoading] = useState(false);

  // Section A — Personal Information state
  const [personalForm, setPersonalForm] = useState({
    name: '',
    dateOfBirth: '',
    gender: '' as ProfileGender,
    address: '',
    areaLocation: '',
  });
  const [personalInitial, setPersonalInitial] = useState(personalForm);
  const [personalBusy, setPersonalBusy] = useState(false);
  const [personalError, setPersonalError] = useState('');
  const [personalSuccess, setPersonalSuccess] = useState('');

  // Section B — Contact Information state
  const [contactForm, setContactForm] = useState({
    email: '',
    phone: '',
    emergencyContactName: '',
    emergencyContactPhone: '',
  });
  const [contactInitial, setContactInitial] = useState(contactForm);
  const [contactBusy, setContactBusy] = useState(false);
  const [contactError, setContactError] = useState('');
  const [contactSuccess, setContactSuccess] = useState('');

  // Profile Photo state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const personalNameInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState('');
  const [photoSuccess, setPhotoSuccess] = useState('');
  const [confirmRemovePhoto, setConfirmRemovePhoto] = useState(false);

  // Section D — Security (Change Password) state
  const [pwForm, setPwForm] = useState({
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
  });
  const [showPw, setShowPw] = useState({
    current: false,
    next: false,
    confirm: false,
  });
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState('');
  const [pwSuccess, setPwSuccess] = useState('');

  const hydrateForms = useCallback((u: UserRecord) => {
    const nextPersonal = {
      name: u.name ?? '',
      dateOfBirth: u.dateOfBirth ?? '',
      gender: (u.gender ?? '') as ProfileGender,
      address: u.address ?? '',
      areaLocation: u.areaLocation ?? '',
    };
    setPersonalForm(nextPersonal);
    setPersonalInitial(nextPersonal);

    const nextContact = {
      email: u.email ?? '',
      phone: u.phone ?? '',
      emergencyContactName: u.emergencyContactName ?? '',
      emergencyContactPhone: u.emergencyContactPhone ?? '',
    };
    setContactForm(nextContact);
    setContactInitial(nextContact);
  }, []);

  const loadActivity = useCallback(async () => {
    setActivityLoading(true);
    try {
      const res = await apiFetch<{ activity: ProfileActivityItem[] }>('/api/auth/profile/activity');
      setActivity(res.activity ?? []);
    } catch {
      // Non-fatal
    } finally {
      setActivityLoading(false);
    }
  }, []);

  const loadProfile = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [profileRes, activityRes] = await Promise.all([
        apiFetch<UserProfilePayload>('/api/auth/profile'),
        apiFetch<{ activity: ProfileActivityItem[] }>('/api/auth/profile/activity'),
      ]);
      syncUser(profileRes.user);
      setAccountInfo(profileRes.accountInfo);
      setPhotoStorage(profileRes.photoStorage);
      hydrateForms(profileRes.user);
      setActivity(activityRes.activity ?? []);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load your profile.');
    } finally {
      setLoading(false);
    }
  }, [hydrateForms, syncUser]);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const handleEditProfileShortcut = () => {
    personalNameInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    personalNameInputRef.current?.focus();
  };

  const handlePersonalSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setPersonalError('');
    setPersonalSuccess('');

    if (personalForm.name.trim().length < 2) {
      setPersonalError('Full name must be at least 2 characters.');
      return;
    }
    if (personalForm.dateOfBirth && !/^\d{4}-\d{2}-\d{2}$/.test(personalForm.dateOfBirth)) {
      setPersonalError('Date of Birth must use YYYY-MM-DD format.');
      return;
    }

    setPersonalBusy(true);
    try {
      const res = await apiFetch<{
        user: UserRecord;
        accountInfo: UserProfileAccountInfo;
      }>('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          name: personalForm.name.trim(),
          dateOfBirth: personalForm.dateOfBirth ? personalForm.dateOfBirth : null,
          gender: personalForm.gender,
          address: personalForm.address.trim(),
          areaLocation: personalForm.areaLocation.trim(),
        }),
      });
      syncUser(res.user);
      setAccountInfo(res.accountInfo);
      const savedPersonal = {
        name: res.user.name,
        dateOfBirth: res.user.dateOfBirth ?? '',
        gender: (res.user.gender ?? '') as ProfileGender,
        address: res.user.address ?? '',
        areaLocation: res.user.areaLocation ?? '',
      };
      setPersonalForm(savedPersonal);
      setPersonalInitial(savedPersonal);
      setPersonalSuccess('Personal information saved.');
      await loadActivity();
    } catch (err) {
      setPersonalError(err instanceof Error ? err.message : 'Unable to save personal information.');
    } finally {
      setPersonalBusy(false);
    }
  };

  const handleContactSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setContactError('');
    setContactSuccess('');

    const cleanEmail = normalizeEmail(contactForm.email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setContactError('Enter a valid email address.');
      return;
    }

    const cleanPhone = normalizeBdPhone(contactForm.phone);
    if (!bdPhoneRegex.test(cleanPhone)) {
      setContactError('Enter a valid Bangladesh phone number (e.g., 017XXXXXXXX or +88017XXXXXXXX).');
      return;
    }

    const rawEmergPhone = contactForm.emergencyContactPhone.trim();
    if (rawEmergPhone && !bdPhoneRegex.test(normalizeBdPhone(rawEmergPhone))) {
      setContactError('Enter a valid Bangladesh emergency contact phone number or leave blank.');
      return;
    }

    setContactBusy(true);
    try {
      const res = await apiFetch<{
        user: UserRecord;
        accountInfo: UserProfileAccountInfo;
        updatedFields: string[];
      }>('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          email: cleanEmail,
          phone: cleanPhone,
          emergencyContactName: contactForm.emergencyContactName.trim(),
          emergencyContactPhone: rawEmergPhone ? normalizeBdPhone(rawEmergPhone) : '',
        }),
      });
      syncUser(res.user);
      setAccountInfo(res.accountInfo);
      const savedContact = {
        email: res.user.email,
        phone: res.user.phone,
        emergencyContactName: res.user.emergencyContactName ?? '',
        emergencyContactPhone: res.user.emergencyContactPhone ?? '',
      };
      setContactForm(savedContact);
      setContactInitial(savedContact);
      setContactSuccess(
        res.updatedFields.includes('email')
          ? 'Contact information saved. Your new login email is active immediately (no verification required).'
          : 'Contact information saved immediately.',
      );
      await loadActivity();
    } catch (err) {
      setContactError(err instanceof Error ? err.message : 'Unable to save contact information.');
    } finally {
      setContactBusy(false);
    }
  };

  const handlePhotoSelect = (e: ChangeEvent<HTMLInputElement>) => {
    setPhotoError('');
    setPhotoSuccess('');
    const file = e.target.files?.[0] ?? null;
    if (!file) return;

    const normalizedType = file.type === 'image/jpg' ? 'image/jpeg' : file.type.toLowerCase();
    if (!(ALLOWED_PROFILE_PHOTO_MIMES as readonly string[]).includes(normalizedType)) {
      setPhotoError('Unsupported file type. Select a JPG, JPEG, PNG, or WebP image.');
      e.target.value = '';
      return;
    }
    if (file.size > MAX_PROFILE_PHOTO_BYTES) {
      setPhotoError('Image exceeds the 5 MB maximum upload size.');
      e.target.value = '';
      return;
    }

    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setSelectedFile(file);
    setPreviewUrl(URL.createObjectURL(file));
  };

  const clearSelectedPhoto = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    setSelectedFile(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handlePhotoUpload = async () => {
    if (!selectedFile) return;
    setPhotoBusy(true);
    setPhotoError('');
    setPhotoSuccess('');
    try {
      const formData = new FormData();
      formData.append('photo', selectedFile);
      const res = await apiFetch<{
        user: UserRecord;
        photoUrl: string;
        photoStorage?: UserProfilePayload['photoStorage'];
      }>('/api/auth/profile/photo', {
        method: 'POST',
        body: formData,
      });
      syncUser(res.user);
      if (res.photoStorage) setPhotoStorage(res.photoStorage);
      clearSelectedPhoto();
      setPhotoSuccess('Profile photo updated.');
      await loadActivity();
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : 'Unable to upload profile photo.');
    } finally {
      setPhotoBusy(false);
    }
  };

  const handlePhotoRemove = async () => {
    setPhotoBusy(true);
    setPhotoError('');
    setPhotoSuccess('');
    try {
      const res = await apiFetch<{ user: UserRecord }>('/api/auth/profile/photo', {
        method: 'DELETE',
      });
      syncUser(res.user);
      setConfirmRemovePhoto(false);
      clearSelectedPhoto();
      setPhotoSuccess('Custom photo removed. Default avatar restored.');
      await loadActivity();
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : 'Unable to remove profile photo.');
    } finally {
      setPhotoBusy(false);
    }
  };

  const pwStrength = evaluatePasswordStrength(pwForm.newPassword);

  const handlePasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setPwError('');
    setPwSuccess('');

    if (!pwForm.currentPassword) {
      setPwError('Enter your current password.');
      return;
    }
    const policyErr = validateNewPasswordPolicy(pwForm.newPassword);
    if (policyErr) {
      setPwError(policyErr);
      return;
    }
    if (pwForm.newPassword !== pwForm.confirmPassword) {
      setPwError('New password and confirmation do not match.');
      return;
    }

    setPwBusy(true);
    try {
      await changePassword(pwForm.currentPassword, pwForm.newPassword, pwForm.confirmPassword);
      setPwSuccess('Password updated. Redirecting to sign in...');
      setPwForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
    } catch (err) {
      setPwError(err instanceof Error ? err.message : 'Unable to update password.');
    } finally {
      setPwBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-500">
        Loading your profile...
      </div>
    );
  }

  if (loadError || !authUser) {
    return (
      <div className="bg-white border border-red-200 rounded-2xl p-6 text-sm text-red-800 space-y-3">
        <div className="flex items-center gap-2 font-semibold">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{loadError || 'Profile unavailable.'}</span>
        </div>
        <button
          type="button"
          onClick={() => void loadProfile()}
          className="px-3 py-1.5 rounded-lg bg-[#DC2626] text-white text-xs font-medium hover:bg-red-700"
        >
          Retry
        </button>
      </div>
    );
  }

  const canonicalRole = toCanonicalRole(authUser.role);
  const roleLabel = accountInfo?.roleLabel ?? ROLE_LABELS[canonicalRole];
  const displayAvatarUrl = previewUrl ?? authUser.profilePhotoUrl ?? null;

  const strengthBarColors = [
    'bg-slate-200',
    'bg-red-500',
    'bg-amber-500',
    'bg-blue-500',
    'bg-emerald-600',
  ];

  return (
    <div className="space-y-6">
      {/* Profile Header */}
      <section className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-5">
          <div className="flex flex-col sm:flex-row sm:items-center gap-4">
            <div className="relative self-start">
              <UserAvatar name={authUser.name} photoUrl={displayAvatarUrl} size="xl" />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                aria-label="Choose profile photo"
                className="absolute bottom-0 right-0 w-8 h-8 rounded-full bg-[#DC2626] text-white flex items-center justify-center shadow-sm hover:bg-red-700 transition-colors border-2 border-white"
                title="Change profile photo"
              >
                <Camera className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div className="space-y-1.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-xl font-bold text-slate-900 truncate">
                  {authUser.name}
                </h2>
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-red-50 text-[#DC2626] border border-red-200">
                  <Shield className="w-3 h-3" aria-hidden="true" />
                  {roleLabel}
                </span>
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                  {accountInfo?.status ?? authUser.status}
                </span>
              </div>
              <div className="text-sm text-slate-600 flex flex-wrap items-center gap-x-3 gap-y-1">
                {accountInfo?.designation && <span>{accountInfo.designation}</span>}
                {accountInfo?.department && (
                  <>
                    <span className="text-slate-300" aria-hidden="true">·</span>
                    <span>{accountInfo.department}</span>
                  </>
                )}
              </div>
              <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-4 gap-y-1">
                <span>
                  User ID: <strong className="font-mono text-slate-700">{authUser.userCode}</strong>
                </span>
                {accountInfo?.employeeId && (
                  <span>
                    Employee ID:{' '}
                    <strong className="font-mono text-slate-700">{accountInfo.employeeId}</strong>
                  </span>
                )}
                <span>{authUser.email}</span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleEditProfileShortcut}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#DC2626] text-white text-xs font-semibold hover:bg-red-700 transition-colors"
            >
              <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
              Edit Profile
            </button>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Left Column: Personal Info, Contact Info, Security */}
        <div className="xl:col-span-7 space-y-6">
          {/* Section A: Personal Information & Profile Photo */}
          <section
            aria-labelledby="personal-info-heading"
            className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-xs space-y-5"
          >
            <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3.5">
              <div className="w-8 h-8 rounded-lg bg-red-50 text-[#DC2626] flex items-center justify-center">
                <User className="w-4 h-4" aria-hidden="true" />
              </div>
              <div>
                <h3 id="personal-info-heading" className="font-display text-base font-bold text-slate-900">
                  Personal Information
                </h3>
                <p className="text-xs text-slate-500">
                  Manage your display name, profile photo, and residential details.
                </p>
              </div>
            </div>

            {/* Profile Photo Controls */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <UserAvatar name={authUser.name} photoUrl={displayAvatarUrl} size="lg" />
                  <div className="text-xs space-y-0.5">
                    <div className="font-semibold text-slate-800">Profile Photo</div>
                    <div className="text-slate-500">
                      JPG, JPEG, PNG, or WebP · Max 5 MB
                    </div>
                    {selectedFile && (
                      <div className="text-[#DC2626] font-medium">
                        Preview ready ({Math.max(1, Math.round(selectedFile.size / 1024))} KB) — click Upload Photo to save.
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={fileInputRef}
                    id="profile-photo-input"
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={handlePhotoSelect}
                    className="sr-only"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={photoBusy}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                  >
                    <Camera className="w-3.5 h-3.5" aria-hidden="true" />
                    {authUser.profilePhotoUrl ? 'Replace Photo' : 'Select Photo'}
                  </button>

                  {selectedFile && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handlePhotoUpload()}
                        disabled={photoBusy}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#DC2626] text-white text-xs font-semibold hover:bg-red-700 disabled:opacity-50"
                      >
                        <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                        {photoBusy ? 'Uploading...' : 'Upload Photo'}
                      </button>
                      <button
                        type="button"
                        onClick={clearSelectedPhoto}
                        disabled={photoBusy}
                        className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-600 hover:bg-white"
                      >
                        Cancel
                      </button>
                    </>
                  )}

                  {authUser.profilePhotoUrl && !selectedFile && (
                    <button
                      type="button"
                      onClick={() => setConfirmRemovePhoto(true)}
                      disabled={photoBusy}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-red-200 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      Remove
                    </button>
                  )}
                </div>
              </div>

              {photoError && (
                <div role="alert" className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                  {photoError}
                </div>
              )}
              {photoSuccess && (
                <div role="status" className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{photoSuccess}</span>
                </div>
              )}
              {photoStorage?.persistentWarning && (
                <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  {photoStorage.persistentWarning}
                </div>
              )}
            </div>

            <form onSubmit={handlePersonalSubmit} className="space-y-4">
              {personalError && (
                <div role="alert" className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                  {personalError}
                </div>
              )}
              {personalSuccess && (
                <div role="status" className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{personalSuccess}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label htmlFor="profile-full-name" className="block text-xs font-medium text-slate-700 mb-1">
                    Full Name <span className="text-[#DC2626]">*</span>
                  </label>
                  <input
                    ref={personalNameInputRef}
                    id="profile-full-name"
                    type="text"
                    required
                    minLength={2}
                    maxLength={120}
                    value={personalForm.name}
                    onChange={(e) => setPersonalForm((p) => ({ ...p, name: e.target.value }))}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-200 focus:border-[#DC2626]"
                  />
                </div>

                <div>
                  <label htmlFor="profile-dob" className="block text-xs font-medium text-slate-700 mb-1">
                    Date of Birth
                  </label>
                  <input
                    id="profile-dob"
                    type="date"
                    value={personalForm.dateOfBirth}
                    onChange={(e) => setPersonalForm((p) => ({ ...p, dateOfBirth: e.target.value }))}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-200 focus:border-[#DC2626]"
                  />
                </div>

                <div>
                  <label htmlFor="profile-gender" className="block text-xs font-medium text-slate-700 mb-1">
                    Gender
                  </label>
                  <select
                    id="profile-gender"
                    value={personalForm.gender}
                    onChange={(e) =>
                      setPersonalForm((p) => ({ ...p, gender: e.target.value as ProfileGender }))
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-red-200 focus:border-[#DC2626]"
                  >
                    {PROFILE_GENDERS.map((g) => (
                      <option key={g || 'unspecified'} value={g}>
                        {g || 'Not specified'}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="profile-address" className="block text-xs font-medium text-slate-700 mb-1">
                    Address
                  </label>
                  <div className="relative">
                    <MapPin className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
                    <input
                      id="profile-address"
                      type="text"
                      maxLength={300}
                      placeholder="House, Road, Residential Area"
                      value={personalForm.address}
                      onChange={(e) => setPersonalForm((p) => ({ ...p, address: e.target.value }))}
                      className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-200 focus:border-[#DC2626]"
                    />
                  </div>
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="profile-area" className="block text-xs font-medium text-slate-700 mb-1">
                    Area / Location
                  </label>
                  <input
                    id="profile-area"
                    type="text"
                    maxLength={120}
                    placeholder="e.g., Panchlaish, Chattogram"
                    value={personalForm.areaLocation}
                    onChange={(e) => setPersonalForm((p) => ({ ...p, areaLocation: e.target.value }))}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-200 focus:border-[#DC2626]"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => {
                    setPersonalForm(personalInitial);
                    setPersonalError('');
                    setPersonalSuccess('');
                  }}
                  className="px-3.5 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={personalBusy}
                  className="px-4 py-2 rounded-lg bg-[#DC2626] text-white text-xs font-semibold hover:bg-red-700 disabled:opacity-50"
                >
                  {personalBusy ? 'Saving...' : 'Save Personal Info'}
                </button>
              </div>
            </form>
          </section>

          {/* Section B: Contact Information */}
          <section
            aria-labelledby="contact-info-heading"
            className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-xs space-y-5"
          >
            <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3.5">
              <div className="w-8 h-8 rounded-lg bg-red-50 text-[#DC2626] flex items-center justify-center">
                <Mail className="w-4 h-4" aria-hidden="true" />
              </div>
              <div>
                <h3 id="contact-info-heading" className="font-display text-base font-bold text-slate-900">
                  Contact Information
                </h3>
                <p className="text-xs text-slate-500">
                  Email and phone changes apply immediately without email verification.
                </p>
              </div>
            </div>

            <form onSubmit={handleContactSubmit} className="space-y-4">
              {contactError && (
                <div role="alert" className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                  {contactError}
                </div>
              )}
              {contactSuccess && (
                <div role="status" className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{contactSuccess}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="profile-email" className="block text-xs font-medium text-slate-700 mb-1">
                    Email Address (Login ID) <span className="text-[#DC2626]">*</span>
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
                    <input
                      id="profile-email"
                      type="email"
                      required
                      value={contactForm.email}
                      onChange={(e) => setContactForm((c) => ({ ...c, email: e.target.value }))}
                      className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-200 focus:border-[#DC2626]"
                    />
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500">
                    Active immediately for your next sign-in; your current session stays active.
                  </p>
                </div>

                <div>
                  <label htmlFor="profile-phone" className="block text-xs font-medium text-slate-700 mb-1">
                    Phone Number (BD) <span className="text-[#DC2626]">*</span>
                  </label>
                  <div className="relative">
                    <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
                    <input
                      id="profile-phone"
                      type="tel"
                      required
                      placeholder="017XXXXXXXX or +88017XXXXXXXX"
                      value={contactForm.phone}
                      onChange={(e) => setContactForm((c) => ({ ...c, phone: e.target.value }))}
                      className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-200 focus:border-[#DC2626]"
                    />
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500">
                    Normalized automatically to 11-digit Bangladesh format.
                  </p>
                </div>

                <div>
                  <label htmlFor="profile-emergency-name" className="block text-xs font-medium text-slate-700 mb-1">
                    Emergency Contact Name
                  </label>
                  <input
                    id="profile-emergency-name"
                    type="text"
                    maxLength={120}
                    placeholder="Family member or next of kin"
                    value={contactForm.emergencyContactName}
                    onChange={(e) =>
                      setContactForm((c) => ({ ...c, emergencyContactName: e.target.value }))
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-200 focus:border-[#DC2626]"
                  />
                </div>

                <div>
                  <label htmlFor="profile-emergency-phone" className="block text-xs font-medium text-slate-700 mb-1">
                    Emergency Contact Phone
                  </label>
                  <input
                    id="profile-emergency-phone"
                    type="tel"
                    placeholder="018XXXXXXXX"
                    value={contactForm.emergencyContactPhone}
                    onChange={(e) =>
                      setContactForm((c) => ({ ...c, emergencyContactPhone: e.target.value }))
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-200 focus:border-[#DC2626]"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => {
                    setContactForm(contactInitial);
                    setContactError('');
                    setContactSuccess('');
                  }}
                  className="px-3.5 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={contactBusy}
                  className="px-4 py-2 rounded-lg bg-[#DC2626] text-white text-xs font-semibold hover:bg-red-700 disabled:opacity-50"
                >
                  {contactBusy ? 'Saving...' : 'Save Contact Info'}
                </button>
              </div>
            </form>
          </section>

          {/* Section D: Security — Change Password */}
          <section
            aria-labelledby="security-heading"
            className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-xs space-y-5"
          >
            <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3.5">
              <div className="w-8 h-8 rounded-lg bg-red-50 text-[#DC2626] flex items-center justify-center">
                <KeyRound className="w-4 h-4" aria-hidden="true" />
              </div>
              <div>
                <h3 id="security-heading" className="font-display text-base font-bold text-slate-900">
                  Security & Password
                </h3>
                <p className="text-xs text-slate-500">
                  Changing your password revokes all active sessions and requires signing in again.
                </p>
              </div>
            </div>

            <form onSubmit={handlePasswordSubmit} className="space-y-4">
              {pwError && (
                <div role="alert" className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                  {pwError}
                </div>
              )}
              {pwSuccess && (
                <div role="status" className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>{pwSuccess}</span>
                </div>
              )}

              <div>
                <label htmlFor="profile-current-password" className="block text-xs font-medium text-slate-700 mb-1">
                  Current Password <span className="text-[#DC2626]">*</span>
                </label>
                <div className="relative">
                  <input
                    id="profile-current-password"
                    type={showPw.current ? 'text' : 'password'}
                    autoComplete="current-password"
                    required
                    value={pwForm.currentPassword}
                    onChange={(e) => setPwForm((p) => ({ ...p, currentPassword: e.target.value }))}
                    className="w-full pr-10 pl-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-200 focus:border-[#DC2626]"
                  />
                  <button
                    type="button"
                    aria-label={showPw.current ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPw((s) => ({ ...s, current: !s.current }))}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 focus:outline-none focus:text-slate-700"
                  >
                    {showPw.current ? <EyeOff className="w-4 h-4" aria-hidden="true" /> : <Eye className="w-4 h-4" aria-hidden="true" />}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="profile-new-password" className="block text-xs font-medium text-slate-700 mb-1">
                    New Password <span className="text-[#DC2626]">*</span>
                  </label>
                  <div className="relative">
                    <input
                      id="profile-new-password"
                      type={showPw.next ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      minLength={8}
                      value={pwForm.newPassword}
                      onChange={(e) => setPwForm((p) => ({ ...p, newPassword: e.target.value }))}
                      className="w-full pr-10 pl-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-200 focus:border-[#DC2626]"
                    />
                    <button
                      type="button"
                      aria-label={showPw.next ? 'Hide password' : 'Show password'}
                      onClick={() => setShowPw((s) => ({ ...s, next: !s.next }))}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 focus:outline-none focus:text-slate-700"
                    >
                      {showPw.next ? <EyeOff className="w-4 h-4" aria-hidden="true" /> : <Eye className="w-4 h-4" aria-hidden="true" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label htmlFor="profile-confirm-password" className="block text-xs font-medium text-slate-700 mb-1">
                    Confirm New Password <span className="text-[#DC2626]">*</span>
                  </label>
                  <div className="relative">
                    <input
                      id="profile-confirm-password"
                      type={showPw.confirm ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      minLength={8}
                      value={pwForm.confirmPassword}
                      onChange={(e) => setPwForm((p) => ({ ...p, confirmPassword: e.target.value }))}
                      className="w-full pr-10 pl-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-200 focus:border-[#DC2626]"
                    />
                    <button
                      type="button"
                      aria-label={showPw.confirm ? 'Hide password' : 'Show password'}
                      onClick={() => setShowPw((s) => ({ ...s, confirm: !s.confirm }))}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 focus:outline-none focus:text-slate-700"
                    >
                      {showPw.confirm ? <EyeOff className="w-4 h-4" aria-hidden="true" /> : <Eye className="w-4 h-4" aria-hidden="true" />}
                    </button>
                  </div>
                </div>
              </div>

              {/* Password Strength & Requirements Guidance */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-700">Password Strength</span>
                  <span
                    className={`font-semibold ${
                      pwStrength.score >= 4
                        ? 'text-emerald-700'
                        : pwStrength.score === 3
                          ? 'text-blue-700'
                          : pwStrength.score === 2
                            ? 'text-amber-700'
                            : 'text-slate-500'
                    }`}
                  >
                    {pwForm.newPassword ? pwStrength.label : 'Enter a new password'}
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-1.5" aria-hidden="true">
                  {[1, 2, 3, 4].map((lvl) => (
                    <div
                      key={lvl}
                      className={`h-1.5 rounded-full transition-colors ${
                        pwStrength.score >= lvl ? strengthBarColors[pwStrength.score] : 'bg-slate-200'
                      }`}
                    />
                  ))}
                </div>
                <ul className="grid grid-cols-1 sm:grid-cols-2 gap-1 text-[11px] text-slate-600 pt-1">
                  <li className="flex items-center gap-1.5">
                    <Check
                      className={`w-3.5 h-3.5 ${pwStrength.checks.minLength ? 'text-emerald-600' : 'text-slate-300'}`}
                    />
                    <span>At least 8 characters</span>
                  </li>
                  <li className="flex items-center gap-1.5">
                    <Check
                      className={`w-3.5 h-3.5 ${pwStrength.checks.hasUpper ? 'text-emerald-600' : 'text-slate-300'}`}
                    />
                    <span>At least 1 uppercase letter</span>
                  </li>
                  <li className="flex items-center gap-1.5">
                    <Check
                      className={`w-3.5 h-3.5 ${pwStrength.checks.hasLower ? 'text-emerald-600' : 'text-slate-300'}`}
                    />
                    <span>At least 1 lowercase letter</span>
                  </li>
                  <li className="flex items-center gap-1.5">
                    <Check
                      className={`w-3.5 h-3.5 ${pwStrength.checks.hasNumber ? 'text-emerald-600' : 'text-slate-300'}`}
                    />
                    <span>At least 1 number (symbol recommended)</span>
                  </li>
                </ul>
              </div>

              <div className="flex items-center justify-end pt-2 border-t border-slate-100">
                <button
                  type="submit"
                  disabled={pwBusy}
                  className="px-4 py-2 rounded-lg bg-[#DC2626] text-white text-xs font-semibold hover:bg-red-700 disabled:opacity-50"
                >
                  {pwBusy ? 'Updating Password...' : 'Change Password'}
                </button>
              </div>
            </form>
          </section>
        </div>

        {/* Right Column: Read-Only Account Information & Personal Profile Activity */}
        <div className="xl:col-span-5 space-y-6">
          {/* Section C: Account Information (READ-ONLY) */}
          <section
            aria-labelledby="account-info-heading"
            className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-xs space-y-4"
          >
            <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3.5">
              <div className="w-8 h-8 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center">
                <Lock className="w-4 h-4" aria-hidden="true" />
              </div>
              <div>
                <h3 id="account-info-heading" className="font-display text-base font-bold text-slate-900">
                  Account Information
                </h3>
                <p className="text-xs text-slate-500">Read-only system & employment metadata</p>
              </div>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 text-xs text-slate-600">
              Role, permissions, department, and account status are managed strictly by authorized clinic administrators.
            </div>

            <dl className="divide-y divide-slate-100 text-xs">
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-slate-500">User ID</dt>
                <dd className="font-mono font-semibold text-slate-900 text-right">
                  {accountInfo?.userCode ?? authUser.userCode}{' '}
                  <span className="text-slate-400 font-normal">({accountInfo?.userId ?? authUser.id})</span>
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-slate-500">Employee ID</dt>
                <dd className="font-mono font-semibold text-slate-900 text-right">
                  {accountInfo?.employeeId ?? 'Not linked'}
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-slate-500">Assigned Role</dt>
                <dd className="font-semibold text-[#DC2626] text-right">{roleLabel}</dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-slate-500">Department</dt>
                <dd className="font-medium text-slate-900 text-right">
                  {accountInfo?.department ?? 'Not assigned'}
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-slate-500">Designation</dt>
                <dd className="font-medium text-slate-900 text-right">
                  {accountInfo?.designation ?? 'Not assigned'}
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-slate-500">Account Status</dt>
                <dd className="font-semibold text-emerald-700 text-right">
                  {accountInfo?.status ?? authUser.status}
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-slate-500">Joining Date</dt>
                <dd className="font-medium text-slate-900 text-right">
                  {formatDateOnly(accountInfo?.joiningDate)}
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-slate-500">Account Created</dt>
                <dd className="font-medium text-slate-900 text-right">
                  {formatDateTime(accountInfo?.createdAt ?? authUser.createdAt)}
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-4">
                <dt className="text-slate-500">Last Login</dt>
                <dd className="font-medium text-slate-900 text-right">
                  {formatDateTime(accountInfo?.lastLogin ?? authUser.lastLogin)}
                </dd>
              </div>
            </dl>
          </section>

          {/* Section E: Profile Activity (Own Activity Only) */}
          <section
            aria-labelledby="activity-heading"
            className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-xs space-y-4"
          >
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3.5">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-red-50 text-[#DC2626] flex items-center justify-center">
                  <Clock className="w-4 h-4" aria-hidden="true" />
                </div>
                <div>
                  <h3 id="activity-heading" className="font-display text-base font-bold text-slate-900">
                    Profile Activity
                  </h3>
                  <p className="text-xs text-slate-500">Your recent account & security events</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void loadActivity()}
                disabled={activityLoading}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-600 hover:bg-slate-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${activityLoading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>

            {activity.length === 0 ? (
              <div className="text-xs text-slate-500 py-6 text-center bg-slate-50 rounded-xl border border-slate-100">
                No recent profile activity recorded yet.
              </div>
            ) : (
              <ul className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
                {activity.map((item) => (
                  <li
                    key={item.id}
                    className="p-3 rounded-xl border border-slate-100 bg-slate-50/70 space-y-1 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900">
                        {ACTION_LABELS[item.action] ?? item.action}
                      </span>
                      <span
                        className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${
                          item.success
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-red-50 text-red-700'
                        }`}
                      >
                        {item.success ? 'Recorded' : 'Blocked'}
                      </span>
                    </div>
                    <p className="text-slate-600 leading-relaxed">{item.description}</p>
                    <div className="text-[11px] text-slate-400 flex items-center justify-between gap-2">
                      <span>{formatDateTime(item.timestamp)}</span>
                      <span className="font-mono">{item.auditCode}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>

      {/* Confirm Remove Photo Dialog */}
      {confirmRemovePhoto && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="remove-photo-title"
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
        >
          <div className="bg-white rounded-2xl max-w-sm w-full border border-slate-200 shadow-xl p-5 space-y-4 text-xs">
            <h4 id="remove-photo-title" className="font-display text-base font-bold text-slate-900">
              Remove Profile Photo?
            </h4>
            <p className="text-slate-600 leading-relaxed">
              Your custom photo will be removed and your account will revert to the default initials avatar.
            </p>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfirmRemovePhoto(false)}
                disabled={photoBusy}
                className="px-3.5 py-2 rounded-lg border border-slate-300 font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handlePhotoRemove()}
                disabled={photoBusy}
                className="px-3.5 py-2 rounded-lg bg-[#DC2626] text-white font-semibold hover:bg-red-700 disabled:opacity-50"
              >
                {photoBusy ? 'Removing...' : 'Remove Photo'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
