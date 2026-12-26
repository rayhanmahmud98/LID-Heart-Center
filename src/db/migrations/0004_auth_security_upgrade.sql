-- LID Heart Center ERP — Auth & Account Security Upgrade Migration (0004)
-- Adds forced password change tracking, email verification timestamp,
-- Gmail OTP verification storage, single-use password reset tokens,
-- and account recovery event history.
-- Safe to run on existing databases with 0001–0003 applied; never drops data.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMP NULL;

CREATE TABLE IF NOT EXISTS email_verification_otps (
  id TEXT PRIMARY KEY,
  purpose TEXT NOT NULL,
  email TEXT NOT NULL,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  pending_name TEXT,
  pending_phone TEXT,
  pending_password_hash TEXT,
  otp_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  expires_at TIMESTAMP NOT NULL,
  consumed_at TIMESTAMP NULL,
  invalidated_at TIMESTAMP NULL,
  resend_available_at TIMESTAMP NOT NULL,
  requested_ip TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_email_otp_purpose CHECK (purpose IN ('SUPER_ADMIN_SETUP', 'SUPER_ADMIN_RECOVERY')),
  CONSTRAINT chk_email_otp_attempts CHECK (attempts >= 0 AND max_attempts >= 1)
);

CREATE INDEX IF NOT EXISTS idx_email_otp_email_purpose
  ON email_verification_otps (LOWER(email), purpose, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_email_otp_expires
  ON email_verification_otps (expires_at);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL,
  expires_at TIMESTAMP NOT NULL,
  used_at TIMESTAMP NULL,
  requested_ip TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_password_reset_purpose CHECK (purpose IN ('SUPER_ADMIN_RECOVERY'))
);

CREATE INDEX IF NOT EXISTS idx_password_reset_user
  ON password_reset_tokens (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_password_reset_expires
  ON password_reset_tokens (expires_at);

CREATE TABLE IF NOT EXISTS account_recovery_events (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  email TEXT NOT NULL,
  event_type TEXT NOT NULL,
  success BOOLEAN NOT NULL,
  ip_address TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_recovery_events_email
  ON account_recovery_events (LOWER(email), created_at DESC);

CREATE INDEX IF NOT EXISTS idx_recovery_events_created
  ON account_recovery_events (created_at DESC);
