import { z } from 'zod';
import { bdPhoneRegex, normalizeBdPhone } from './validation.ts';

export type ProfileGender = '' | 'Male' | 'Female' | 'Other' | 'Prefer not to say';

export const PROFILE_GENDERS: readonly ProfileGender[] = [
  '',
  'Male',
  'Female',
  'Other',
  'Prefer not to say',
] as const;

export const ALLOWED_SELF_SERVICE_PROFILE_FIELDS = [
  'name',
  'email',
  'phone',
  'dateOfBirth',
  'gender',
  'address',
  'areaLocation',
  'emergencyContactName',
  'emergencyContactPhone',
] as const;

export const PRIVILEGED_FORBIDDEN_PROFILE_FIELDS = [
  'id',
  'userId',
  'user_id',
  'userCode',
  'user_code',
  'role',
  'legacyRole',
  'legacy_role',
  'permissions',
  'isMainAdmin',
  'is_main_admin',
  'status',
  'accountStatus',
  'employmentStatus',
  'department',
  'designation',
  'joiningDate',
  'salaryPaisa',
  'salaryBdt',
  'salary',
  'createdAt',
  'lastLogin',
  'passwordHash',
  'password',
  'accountLocked',
  'securityFlags',
  'profilePhotoPath',
  'profilePhotoMime',
  'mustChangePassword',
  'must_change_password',
  'emailVerifiedAt',
  'email_verified_at',
] as const;

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function normalizeOptionalPhone(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return normalizeBdPhone(trimmed);
}

export function detectPrivilegedFieldAttempt(payload: Record<string, unknown>): string[] {
  const forbiddenSet = new Set<string>(PRIVILEGED_FORBIDDEN_PROFILE_FIELDS);
  return Object.keys(payload).filter((k) => forbiddenSet.has(k));
}

export const selfServiceProfileUpdateSchema = z
  .object({
    name: z.string().trim().min(2, 'Full name must be at least 2 characters').max(120).optional(),
    email: z.string().trim().email('Enter a valid email address').max(160).optional(),
    phone: z
      .string()
      .trim()
      .refine((v) => bdPhoneRegex.test(normalizeBdPhone(v)), {
        message: 'Enter a valid Bangladesh phone number (e.g., 017XXXXXXXX or +88017XXXXXXXX)',
      })
      .optional(),
    dateOfBirth: z
      .union([
        z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format'),
        z.literal(''),
        z.null(),
      ])
      .optional(),
    gender: z.enum(['', 'Male', 'Female', 'Other', 'Prefer not to say']).optional(),
    address: z.string().trim().max(300, 'Address must be 300 characters or fewer').optional(),
    areaLocation: z.string().trim().max(120, 'Area / Location must be 120 characters or fewer').optional(),
    emergencyContactName: z
      .string()
      .trim()
      .max(120, 'Emergency contact name must be 120 characters or fewer')
      .optional(),
    emergencyContactPhone: z
      .string()
      .trim()
      .max(24)
      .refine((v) => v === '' || bdPhoneRegex.test(normalizeBdPhone(v)), {
        message: 'Enter a valid Bangladesh emergency phone number or leave blank',
      })
      .optional(),
  })
  .strict();

export type SelfServiceProfileUpdateInput = z.infer<typeof selfServiceProfileUpdateSchema>;

export interface PasswordStrengthResult {
  score: 0 | 1 | 2 | 3 | 4;
  label: 'Weak' | 'Fair' | 'Good' | 'Strong';
  checks: {
    minLength: boolean;
    hasUpper: boolean;
    hasLower: boolean;
    hasNumber: boolean;
    hasSymbol: boolean;
  };
}

export function evaluatePasswordStrength(password: string): PasswordStrengthResult {
  const checks = {
    minLength: password.length >= 8,
    hasUpper: /[A-Z]/.test(password),
    hasLower: /[a-z]/.test(password),
    hasNumber: /\d/.test(password),
    hasSymbol: /[^A-Za-z0-9]/.test(password),
  };

  if (!password) {
    return { score: 0, label: 'Weak', checks };
  }

  let points = 0;
  if (checks.minLength) points += 1;
  if (checks.hasUpper && checks.hasLower) points += 1;
  if (checks.hasNumber) points += 1;
  if (checks.hasSymbol || password.length >= 12) points += 1;

  const score = Math.min(4, Math.max(0, points)) as 0 | 1 | 2 | 3 | 4;
  const label: PasswordStrengthResult['label'] =
    score >= 4 ? 'Strong' : score === 3 ? 'Good' : score === 2 ? 'Fair' : 'Weak';

  return { score, label, checks };
}

export function validateNewPasswordPolicy(password: string): string | null {
  if (password.length < 8) {
    return 'New password must be at least 8 characters long.';
  }
  if (password.length > 128) {
    return 'New password must be 128 characters or fewer.';
  }
  const { checks } = evaluatePasswordStrength(password);
  if (!checks.hasUpper || !checks.hasLower || !checks.hasNumber) {
    return 'New password must include uppercase, lowercase, and at least one number.';
  }
  return null;
}

export const MAX_PROFILE_PHOTO_BYTES = 5 * 1024 * 1024; // 5 MB

export const ALLOWED_PROFILE_PHOTO_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export type AllowedProfilePhotoMime = (typeof ALLOWED_PROFILE_PHOTO_MIMES)[number];

export function getInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter((p) => p.length > 0 && !/^(dr\.?|mr\.?|mrs\.?|ms\.?)$/i.test(p));
  if (parts.length === 0) {
    const fallback = name.trim().slice(0, 2);
    return fallback ? fallback.toUpperCase() : 'LH';
  }
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return `${parts[0][0] ?? ''}${parts[parts.length - 1][0] ?? ''}`.toUpperCase();
}
