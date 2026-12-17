-- LID Heart Center Clinic ERP — PostgreSQL Initial Migration (0001)
-- Enforces relational integrity, check constraints, partial unique indexes,
-- append-only audit log protection, and Main Admin ownership protection.
-- Transaction boundaries are managed atomically by src/db/migrationRunner.ts.

CREATE TABLE IF NOT EXISTS clinic_settings (
  id SERIAL PRIMARY KEY,
  clinic_name TEXT NOT NULL,
  address TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'BDT',
  currency_symbol TEXT NOT NULL DEFAULT '৳',
  timezone TEXT NOT NULL DEFAULT 'Asia/Dhaka',
  operating_hours_start TEXT NOT NULL DEFAULT '08:30',
  operating_hours_end TEXT NOT NULL DEFAULT '21:00',
  appointment_duration_minutes INTEGER NOT NULL DEFAULT 60 CHECK (appointment_duration_minutes BETWEEN 15 AND 180),
  patient_id_prefix TEXT NOT NULL DEFAULT 'LHC-P',
  receipt_prefix TEXT NOT NULL DEFAULT 'LHC-RCP',
  default_package_fee_paisa INTEGER NOT NULL DEFAULT 9500000 CHECK (default_package_fee_paisa >= 0),
  max_sessions_per_package INTEGER NOT NULL DEFAULT 35 CHECK (max_sessions_per_package = 35),
  session_timeout_minutes INTEGER NOT NULL DEFAULT 480,
  enforce_duplicate_trx_id_check BOOLEAN NOT NULL DEFAULT TRUE,
  require_follow_up_reminder_alerts BOOLEAN NOT NULL DEFAULT TRUE,
  backup_retention_days INTEGER NOT NULL DEFAULT 90,
  environment_mode TEXT NOT NULL DEFAULT 'demo' CHECK (environment_mode IN ('demo', 'production')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  user_code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('MAIN_ADMIN', 'SYSTEM_ADMIN', 'CLINIC_MANAGER', 'RECEPTIONIST', 'ACCOUNTANT', 'DOCTOR', 'EECP_OPERATOR')),
  permissions JSONB NOT NULL,
  is_main_admin BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive', 'Suspended')),
  last_login TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  ip_address TEXT NOT NULL DEFAULT '',
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS staff_profiles (
  id TEXT PRIMARY KEY,
  staff_code TEXT NOT NULL UNIQUE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  department TEXT NOT NULL,
  designation TEXT NOT NULL,
  joining_date TEXT NOT NULL,
  employment_status TEXT NOT NULL DEFAULT 'Active' CHECK (employment_status IN ('Active', 'On Leave', 'Resigned', 'Terminated')),
  salary_paisa INTEGER NOT NULL DEFAULT 0 CHECK (salary_paisa >= 0),
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS eecp_machines (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  room TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Available' CHECK (status IN ('Available', 'In Use', 'Maintenance')),
  notes TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS seminars (
  id TEXT PRIMARY KEY,
  seminar_code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  date TEXT NOT NULL,
  time TEXT NOT NULL,
  venue TEXT NOT NULL,
  speaker TEXT NOT NULL,
  organizer TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Upcoming' CHECK (status IN ('Upcoming', 'Ongoing', 'Completed', 'Cancelled')),
  description TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS patients (
  id TEXT PRIMARY KEY,
  patient_code TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  date_of_birth TEXT,
  age INTEGER NOT NULL CHECK (age BETWEEN 1 AND 120),
  gender TEXT NOT NULL CHECK (gender IN ('Male', 'Female', 'Other')),
  address TEXT NOT NULL,
  area_thana TEXT NOT NULL,
  emergency_contact TEXT NOT NULL,
  registration_date TEXT NOT NULL,
  registration_source TEXT NOT NULL,
  referral_source TEXT NOT NULL DEFAULT '',
  assigned_doctor_id TEXT REFERENCES staff_profiles(id) ON DELETE SET NULL,
  medical_history TEXT NOT NULL DEFAULT '',
  existing_conditions TEXT NOT NULL DEFAULT '',
  current_medications TEXT NOT NULL DEFAULT '',
  allergies TEXT NOT NULL DEFAULT '',
  clinical_notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Treatment Completed', 'On Hold', 'Discontinued', 'Archived')),
  source_lead_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS seminar_registrations (
  id TEXT PRIMARY KEY,
  registration_code TEXT NOT NULL UNIQUE,
  seminar_id TEXT NOT NULL REFERENCES seminars(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  age INTEGER NOT NULL CHECK (age BETWEEN 12 AND 115),
  gender TEXT NOT NULL DEFAULT 'Not Collected' CHECK (gender IN ('Male', 'Female', 'Other', 'Not Collected')),
  area_thana TEXT NOT NULL,
  reported_heart_condition TEXT NOT NULL DEFAULT '',
  attendance_status TEXT NOT NULL DEFAULT 'Registered' CHECK (attendance_status IN ('Registered', 'Attended', 'Absent')),
  registration_source TEXT NOT NULL DEFAULT 'Seminar Desk',
  lead_status TEXT NOT NULL DEFAULT 'New Lead' CHECK (lead_status IN ('New Lead', 'Contacted', 'Follow-up Required', 'Consultation Booked', 'Converted to Patient', 'Not Interested')),
  follow_up_date TEXT,
  follow_up_notes TEXT NOT NULL DEFAULT '',
  assigned_staff_id TEXT REFERENCES staff_profiles(id) ON DELETE SET NULL,
  converted_patient_id TEXT REFERENCES patients(id) ON DELETE SET NULL,
  converted_at TIMESTAMPTZ,
  converted_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS seminar_lead_activities (
  id TEXT PRIMARY KEY,
  registration_id TEXT NOT NULL REFERENCES seminar_registrations(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  staff_id TEXT NOT NULL,
  staff_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS eecp_treatments (
  id TEXT PRIMARY KEY,
  treatment_code TEXT NOT NULL UNIQUE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  package_fee_paisa INTEGER NOT NULL CHECK (package_fee_paisa >= 0),
  discount_paisa INTEGER NOT NULL DEFAULT 0 CHECK (discount_paisa >= 0 AND discount_paisa <= package_fee_paisa),
  net_package_paisa INTEGER NOT NULL CHECK (net_package_paisa = package_fee_paisa - discount_paisa),
  start_date TEXT NOT NULL,
  expected_completion_date TEXT NOT NULL,
  assigned_doctor_id TEXT REFERENCES staff_profiles(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Planned', 'Active', 'On Hold', 'Completed', 'Discontinued')),
  completed_sessions_count INTEGER NOT NULL DEFAULT 0 CHECK (completed_sessions_count BETWEEN 0 AND 35),
  total_sessions_target INTEGER NOT NULL DEFAULT 35 CHECK (total_sessions_target = 35),
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS eecp_sessions (
  id TEXT PRIMARY KEY,
  session_code TEXT NOT NULL UNIQUE,
  treatment_id TEXT NOT NULL REFERENCES eecp_treatments(id) ON DELETE RESTRICT,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  session_number INTEGER NOT NULL CHECK (session_number BETWEEN 1 AND 35),
  session_date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  machine_id TEXT NOT NULL REFERENCES eecp_machines(id) ON DELETE RESTRICT,
  pre_bp TEXT NOT NULL DEFAULT '',
  post_bp TEXT NOT NULL DEFAULT '',
  pre_pulse INTEGER,
  post_pulse INTEGER,
  ds_ratio TEXT NOT NULL DEFAULT '',
  operator_id TEXT REFERENCES staff_profiles(id) ON DELETE SET NULL,
  doctor_id TEXT REFERENCES staff_profiles(id) ON DELETE SET NULL,
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Scheduled' CHECK (status IN ('Scheduled', 'In Progress', 'Completed', 'Cancelled', 'Missed')),
  appointment_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Critical DB-level constraint: No duplicate completed session numbers within a treatment
CREATE UNIQUE INDEX IF NOT EXISTS uq_eecp_completed_session_per_treatment
  ON eecp_sessions (treatment_id, session_number)
  WHERE status = 'Completed';

CREATE TABLE IF NOT EXISTS appointments (
  id TEXT PRIMARY KEY,
  appointment_code TEXT NOT NULL UNIQUE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  treatment_id TEXT REFERENCES eecp_treatments(id) ON DELETE SET NULL,
  machine_id TEXT NOT NULL REFERENCES eecp_machines(id) ON DELETE RESTRICT,
  staff_id TEXT REFERENCES staff_profiles(id) ON DELETE SET NULL,
  doctor_id TEXT REFERENCES staff_profiles(id) ON DELETE SET NULL,
  appointment_date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 60 CHECK (duration_minutes BETWEEN 15 AND 180),
  appointment_type TEXT NOT NULL DEFAULT 'EECP Session',
  status TEXT NOT NULL DEFAULT 'Scheduled' CHECK (status IN ('Scheduled', 'Confirmed', 'In Progress', 'Completed', 'Cancelled', 'No Show')),
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS bank_providers (
  id TEXT PRIMARY KEY,
  bank_code TEXT NOT NULL UNIQUE,
  bank_name TEXT NOT NULL,
  account_name TEXT NOT NULL,
  masked_account_number TEXT NOT NULL,
  account_last4 TEXT NOT NULL,
  branch TEXT NOT NULL,
  routing_number TEXT NOT NULL DEFAULT '',
  account_type TEXT NOT NULL DEFAULT 'Current',
  status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive')),
  notes TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS mfs_providers (
  id TEXT PRIMARY KEY,
  provider_code TEXT NOT NULL UNIQUE,
  provider_name TEXT NOT NULL,
  account_name TEXT NOT NULL,
  masked_account_number TEXT NOT NULL,
  account_last4 TEXT NOT NULL,
  account_type TEXT NOT NULL DEFAULT 'Merchant',
  status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive')),
  notes TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  payment_code TEXT NOT NULL UNIQUE,
  receipt_number TEXT NOT NULL UNIQUE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  treatment_id TEXT NOT NULL REFERENCES eecp_treatments(id) ON DELETE RESTRICT,
  payment_datetime TEXT NOT NULL,
  amount_paisa INTEGER NOT NULL CHECK (amount_paisa > 0),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('Cash', 'bKash/MFS', 'Nagad/MFS', 'Bank Transfer', 'Card/POS', 'Other')),
  provider_type TEXT,
  provider_id TEXT,
  provider_snapshot JSONB,
  external_trx_id TEXT NOT NULL,
  masked_sender_account TEXT NOT NULL DEFAULT '',
  previous_balance_paisa INTEGER NOT NULL,
  remaining_balance_snapshot_paisa INTEGER NOT NULL,
  received_by_id TEXT NOT NULL,
  received_by_name TEXT NOT NULL,
  verification_status TEXT NOT NULL DEFAULT 'Pending Verification' CHECK (verification_status IN ('Pending Verification', 'Verified', 'Rejected')),
  verified_by_id TEXT,
  verified_by_name TEXT,
  verified_at TIMESTAMPTZ,
  rejection_reason TEXT NOT NULL DEFAULT '',
  remarks TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Critical DB-level constraint: Detect duplicate Provider + External TrxID across digital payments
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_provider_trx_id
  ON payments (provider_type, provider_id, UPPER(external_trx_id))
  WHERE provider_id IS NOT NULL AND external_trx_id <> 'N/A — Cash Payment';

CREATE TABLE IF NOT EXISTS installment_plans (
  id TEXT PRIMARY KEY,
  treatment_id TEXT NOT NULL REFERENCES eecp_treatments(id) ON DELETE CASCADE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  installment_number INTEGER NOT NULL CHECK (installment_number >= 1),
  due_date TEXT NOT NULL,
  amount_paisa INTEGER NOT NULL CHECK (amount_paisa > 0),
  status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Paid', 'Overdue', 'Waived')),
  notes TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS refunds (
  id TEXT PRIMARY KEY,
  refund_code TEXT NOT NULL UNIQUE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  treatment_id TEXT NOT NULL REFERENCES eecp_treatments(id) ON DELETE RESTRICT,
  payment_id TEXT REFERENCES payments(id) ON DELETE SET NULL,
  refund_date TEXT NOT NULL,
  amount_paisa INTEGER NOT NULL CHECK (amount_paisa > 0),
  refund_method TEXT NOT NULL,
  reason TEXT NOT NULL,
  verification_status TEXT NOT NULL DEFAULT 'Pending Verification' CHECK (verification_status IN ('Pending Verification', 'Verified', 'Rejected')),
  verified_by_id TEXT,
  verified_by_name TEXT,
  verified_at TIMESTAMPTZ,
  created_by_id TEXT NOT NULL,
  created_by_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS expenses (
  id TEXT PRIMARY KEY,
  expense_code TEXT NOT NULL UNIQUE,
  voucher_number TEXT NOT NULL UNIQUE,
  expense_date TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  amount_paisa INTEGER NOT NULL CHECK (amount_paisa > 0),
  payment_method TEXT NOT NULL,
  paid_to TEXT NOT NULL,
  reference TEXT NOT NULL DEFAULT '',
  recorded_by_id TEXT NOT NULL,
  recorded_by_name TEXT NOT NULL,
  approved_by_id TEXT,
  approved_by_name TEXT,
  approved_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'Pending Approval' CHECK (status IN ('Pending Approval', 'Approved', 'Rejected')),
  rejection_reason TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  audit_code TEXT NOT NULL UNIQUE,
  timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  user_id TEXT,
  user_name TEXT NOT NULL,
  user_role TEXT NOT NULL,
  action TEXT NOT NULL,
  module TEXT NOT NULL,
  record_type TEXT NOT NULL,
  record_id TEXT NOT NULL,
  description TEXT NOT NULL,
  previous_values JSONB,
  new_values JSONB,
  success BOOLEAN NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  ip_address TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS backups (
  id TEXT PRIMARY KEY,
  backup_code TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by_id TEXT NOT NULL,
  created_by_name TEXT NOT NULL,
  environment_mode TEXT NOT NULL,
  scope TEXT NOT NULL,
  record_counts JSONB NOT NULL,
  checksum_sha256 TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Verified',
  notes TEXT NOT NULL DEFAULT '',
  snapshot_data JSONB
);

-- Append-only Audit Log DB Protection
CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Audit logs are append-only and cannot be updated or deleted.';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation();

-- Main Admin DB-Level Protection
CREATE OR REPLACE FUNCTION protect_main_admin_account()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.is_main_admin = TRUE THEN
    RAISE EXCEPTION 'Main Admin account cannot be deleted.';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.is_main_admin = TRUE THEN
    IF NEW.status <> 'Active' OR NEW.role <> 'MAIN_ADMIN' OR NEW.is_main_admin = FALSE THEN
      RAISE EXCEPTION 'Main Admin account cannot be deactivated, demoted, or have ownership removed.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_protect_main_admin ON users;
CREATE TRIGGER trg_protect_main_admin
  BEFORE UPDATE OR DELETE ON users
  FOR EACH ROW EXECUTE FUNCTION protect_main_admin_account();

-- Enforce single Main Admin record and sync query performance indexes with src/db/schema.ts
CREATE UNIQUE INDEX IF NOT EXISTS uq_single_main_admin
  ON users (is_main_admin)
  WHERE is_main_admin = TRUE;

CREATE INDEX IF NOT EXISTS idx_users_role ON users (role);
CREATE INDEX IF NOT EXISTS idx_users_status ON users (status);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_staff_department ON staff_profiles (department);
CREATE INDEX IF NOT EXISTS idx_seminars_date ON seminars (date);
CREATE INDEX IF NOT EXISTS idx_patients_phone ON patients (phone);
CREATE INDEX IF NOT EXISTS idx_patients_name ON patients (full_name);
CREATE INDEX IF NOT EXISTS idx_patients_status ON patients (status);
CREATE INDEX IF NOT EXISTS idx_seminar_reg_seminar ON seminar_registrations (seminar_id);
CREATE INDEX IF NOT EXISTS idx_seminar_reg_lead_status ON seminar_registrations (lead_status);
CREATE INDEX IF NOT EXISTS idx_seminar_reg_phone ON seminar_registrations (phone);
CREATE INDEX IF NOT EXISTS idx_treatments_patient ON eecp_treatments (patient_id);
CREATE INDEX IF NOT EXISTS idx_eecp_sessions_treatment ON eecp_sessions (treatment_id);
CREATE INDEX IF NOT EXISTS idx_eecp_sessions_date ON eecp_sessions (session_date);
CREATE INDEX IF NOT EXISTS idx_appointments_date ON appointments (appointment_date);
CREATE INDEX IF NOT EXISTS idx_appointments_machine_date ON appointments (machine_id, appointment_date);
CREATE INDEX IF NOT EXISTS idx_payments_patient ON payments (patient_id);
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments (verification_status);
CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses (expense_date);
CREATE INDEX IF NOT EXISTS idx_expenses_status ON expenses (status);
CREATE INDEX IF NOT EXISTS idx_audit_module ON audit_logs (module);
CREATE INDEX IF NOT EXISTS idx_audit_timestamp ON audit_logs (timestamp);
CREATE INDEX IF NOT EXISTS idx_audit_record ON audit_logs (record_id);
