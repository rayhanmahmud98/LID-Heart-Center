-- LID Heart Center Clinic ERP — Service Expansion & Role Consolidation Migration (0002)
-- Preserves all historical 0001 data while introducing:
--   * 4 canonical application roles: SUPER_ADMIN, ADMIN, MANAGER, EMPLOYEE
--   * 3 services: EECP Therapy (36-session v2 + historical 35-session v1), Detox Medicine (20-25), Diet Card
--   * New entities: cabins, doctors, expense_categories, service_enrollments, detox_sessions, diet_cards, diet_daily_logs
--   * Updated constraints & links on 11 existing tables
-- Transaction boundaries are managed atomically by src/db/migrationRunner.ts.

-- ============================================================================
-- 1. NEW MASTER TABLES: cabins, doctors, expense_categories
-- ============================================================================

CREATE TABLE IF NOT EXISTS cabins (
  id TEXT PRIMARY KEY,
  cabin_number TEXT NOT NULL UNIQUE,
  cabin_name TEXT NOT NULL,
  cabin_type TEXT NOT NULL CHECK (cabin_type IN ('EECP', 'Consultation', 'Detox', 'General')),
  status TEXT NOT NULL DEFAULT 'Available' CHECK (status IN ('Available', 'Occupied', 'Maintenance', 'Inactive')),
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Backfill cabins from existing EECP machines rooms so no machine/room assignment is orphaned
INSERT INTO cabins (id, cabin_number, cabin_name, cabin_type, status, notes)
SELECT
  'cab-' || SUBSTRING(MD5(m.room) FROM 1 FOR 8) AS id,
  COALESCE(NULLIF(REGEXP_REPLACE(m.room, '^.*?([0-9]+.*)$', 'CAB-\1'), m.room), 'CAB-' || UPPER(SUBSTRING(MD5(m.room) FROM 1 FOR 4))) AS cabin_number,
  m.room AS cabin_name,
  'EECP' AS cabin_type,
  CASE WHEN m.status = 'Maintenance' THEN 'Maintenance' ELSE 'Available' END AS status,
  'Migrated from EECP machine room configuration' AS notes
FROM eecp_machines m
WHERE TRIM(COALESCE(m.room, '')) <> ''
ON CONFLICT (cabin_number) DO NOTHING;

CREATE TABLE IF NOT EXISTS doctors (
  id TEXT PRIMARY KEY,
  doctor_code TEXT NOT NULL UNIQUE,
  staff_profile_id TEXT REFERENCES staff_profiles(id) ON DELETE SET NULL,
  legacy_staff_id TEXT UNIQUE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  specialization TEXT NOT NULL DEFAULT 'Cardiology',
  qualification TEXT NOT NULL DEFAULT '',
  bmdc_number TEXT NOT NULL DEFAULT '',
  working_days TEXT NOT NULL DEFAULT '',
  working_hours TEXT NOT NULL DEFAULT '',
  consultation_fee_paisa INTEGER NOT NULL DEFAULT 0 CHECK (consultation_fee_paisa >= 0),
  renewal_fee_paisa INTEGER NOT NULL DEFAULT 0 CHECK (renewal_fee_paisa >= 0),
  availability TEXT NOT NULL DEFAULT '',
  default_cabin_id TEXT REFERENCES cabins(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive')),
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Backfill doctors from staff_profiles where department/designation or historical assignments indicate a physician
INSERT INTO doctors (
  id, doctor_code, staff_profile_id, legacy_staff_id, name, phone, specialization,
  consultation_fee_paisa, renewal_fee_paisa, availability, status, notes, created_at
)
SELECT
  'doc-' || st.id AS id,
  'DOC-' || LPAD(ROW_NUMBER() OVER (ORDER BY st.staff_code ASC)::TEXT, 3, '0') AS doctor_code,
  st.id AS staff_profile_id,
  st.id AS legacy_staff_id,
  st.name,
  st.phone,
  COALESCE(NULLIF(st.department, ''), 'Cardiology') AS specialization,
  0 AS consultation_fee_paisa,
  0 AS renewal_fee_paisa,
  'Sat–Thu Clinic Hours' AS availability,
  CASE WHEN st.employment_status = 'Active' THEN 'Active' ELSE 'Inactive' END AS status,
  st.notes,
  st.created_at
FROM staff_profiles st
WHERE (
  LOWER(st.department) LIKE '%cardiology%'
  OR LOWER(st.designation) LIKE '%doctor%'
  OR LOWER(st.designation) LIKE '%cardiologist%'
  OR LOWER(st.designation) LIKE '%consultant%'
  OR EXISTS (SELECT 1 FROM patients p WHERE p.assigned_doctor_id = st.id)
  OR EXISTS (SELECT 1 FROM eecp_treatments t WHERE t.assigned_doctor_id = st.id)
  OR EXISTS (SELECT 1 FROM appointments a WHERE a.doctor_id = st.id)
)
AND NOT EXISTS (SELECT 1 FROM doctors d WHERE d.legacy_staff_id = st.id)
ON CONFLICT (legacy_staff_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS expense_categories (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive')),
  created_by TEXT NOT NULL DEFAULT 'System',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO expense_categories (id, code, name, description, is_system, status, created_by)
VALUES
  ('cat-staff-salaries', 'CAT-001', 'Staff Salaries', 'Monthly payroll and staff compensation', TRUE, 'Active', 'System'),
  ('cat-doctor-honorarium', 'CAT-002', 'Doctor Honorarium', 'Physician consultation and visiting honorarium', TRUE, 'Active', 'System'),
  ('cat-rent-utilities', 'CAT-003', 'Rent & Utilities', 'Clinic lease, electricity, water, and internet', TRUE, 'Active', 'System'),
  ('cat-eecp-maintenance', 'CAT-004', 'EECP Maintenance/Cuffs', 'EECP compressor calibration, bladders, and cuffs', TRUE, 'Active', 'System'),
  ('cat-seminar-marketing', 'CAT-005', 'Seminar & Marketing', 'Awareness seminars, print, and outreach', TRUE, 'Active', 'System'),
  ('cat-medical-supplies', 'CAT-006', 'Medical Supplies', 'ECG gel, electrodes, gloves, and consumables', TRUE, 'Active', 'System'),
  ('cat-office-supplies', 'CAT-007', 'Office Supplies', 'Stationery, printing, and front-desk supplies', TRUE, 'Active', 'System'),
  ('cat-transportation', 'CAT-008', 'Transportation', 'Staff conveyance and clinic courier transport', TRUE, 'Active', 'System'),
  ('cat-other-admin', 'CAT-009', 'Other Administration', 'Miscellaneous clinic administrative costs', TRUE, 'Active', 'System')
ON CONFLICT (name) DO NOTHING;

-- Capture any historical expense category strings not in the default 9
INSERT INTO expense_categories (id, code, name, description, is_system, status, created_by)
SELECT
  'cat-' || SUBSTRING(MD5(e.category) FROM 1 FOR 8),
  'CAT-L-' || UPPER(SUBSTRING(MD5(e.category) FROM 1 FOR 5)),
  e.category,
  'Migrated legacy expense category',
  FALSE,
  'Active',
  'Migration 0002'
FROM (SELECT DISTINCT category FROM expenses WHERE TRIM(COALESCE(category, '')) <> '') e
ON CONFLICT (name) DO NOTHING;

-- ============================================================================
-- 2. SAFE FOUR-ROLE MIGRATION ON users + UPDATED SUPER_ADMIN TRIGGER
-- ============================================================================

ALTER TABLE users ADD COLUMN IF NOT EXISTS legacy_role TEXT;

-- Temporarily suspend Main Admin role check during role migration
DROP TRIGGER IF EXISTS trg_protect_main_admin ON users;

-- Drop old role check constraint on users cleanly
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    WHERE t.relname = 'users'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) LIKE '%role%'
  LOOP
    EXECUTE format('ALTER TABLE users DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;
END $$;

-- Migrate legacy 7 roles to exact 4 roles while retaining legacy_role and granular permissions
UPDATE users
SET
  legacy_role = COALESCE(legacy_role, role),
  role = CASE role
    WHEN 'MAIN_ADMIN' THEN 'SUPER_ADMIN'
    WHEN 'SYSTEM_ADMIN' THEN 'ADMIN'
    WHEN 'CLINIC_MANAGER' THEN 'MANAGER'
    WHEN 'RECEPTIONIST' THEN 'EMPLOYEE'
    WHEN 'ACCOUNTANT' THEN 'EMPLOYEE'
    WHEN 'DOCTOR' THEN 'EMPLOYEE'
    WHEN 'EECP_OPERATOR' THEN 'EMPLOYEE'
    ELSE role
  END,
  updated_at = NOW()
WHERE role IN (
  'MAIN_ADMIN', 'SYSTEM_ADMIN', 'CLINIC_MANAGER',
  'RECEPTIONIST', 'ACCOUNTANT', 'DOCTOR', 'EECP_OPERATOR'
);

ALTER TABLE users
  ADD CONSTRAINT chk_users_role CHECK (role IN ('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'EMPLOYEE'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_single_super_admin
  ON users (role)
  WHERE role = 'SUPER_ADMIN';

-- Reinstall hardened SUPER_ADMIN / Main Admin protection trigger
CREATE OR REPLACE FUNCTION protect_main_admin_account()
RETURNS TRIGGER AS $$
DECLARE
  existing_super_id TEXT;
BEGIN
  IF TG_OP = 'DELETE' AND (OLD.is_main_admin = TRUE OR OLD.role = 'SUPER_ADMIN') THEN
    RAISE EXCEPTION 'Main Admin / SUPER_ADMIN account cannot be deleted.';
  END IF;

  IF TG_OP = 'UPDATE' AND (OLD.is_main_admin = TRUE OR OLD.role = 'SUPER_ADMIN') THEN
    IF NEW.status <> 'Active' OR NEW.role <> 'SUPER_ADMIN' OR NEW.is_main_admin = FALSE THEN
      RAISE EXCEPTION 'Main Admin / SUPER_ADMIN account cannot be deactivated, demoted, or have ownership removed.';
    END IF;
  END IF;

  IF (TG_OP = 'INSERT' OR TG_OP = 'UPDATE') AND (NEW.role = 'SUPER_ADMIN' OR NEW.is_main_admin = TRUE) THEN
    SELECT id INTO existing_super_id
    FROM users
    WHERE (is_main_admin = TRUE OR role = 'SUPER_ADMIN')
      AND id <> NEW.id
    LIMIT 1;
    IF existing_super_id IS NOT NULL THEN
      RAISE EXCEPTION 'Unauthorized creation or promotion of additional SUPER_ADMIN account is blocked.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_protect_main_admin
  BEFORE INSERT OR UPDATE OR DELETE ON users
  FOR EACH ROW EXECUTE FUNCTION protect_main_admin_account();

-- ============================================================================
-- 3. CLINIC SETTINGS EXPANSION (36-SESSION V2 DEFAULT, DEADLINE & FREE WINDOW)
-- ============================================================================

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    WHERE t.relname = 'clinic_settings'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) LIKE '%max_sessions_per_package%'
  LOOP
    EXECUTE format('ALTER TABLE clinic_settings DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE clinic_settings
  ADD COLUMN IF NOT EXISTS default_session_durations JSONB NOT NULL DEFAULT '{"session1":20,"session2":40,"session3Plus":60}'::jsonb,
  ADD COLUMN IF NOT EXISTS payment_deadline_days INTEGER NOT NULL DEFAULT 45,
  ADD COLUMN IF NOT EXISTS free_consultation_days INTEGER NOT NULL DEFAULT 30;

ALTER TABLE clinic_settings
  ALTER COLUMN max_sessions_per_package SET DEFAULT 36;

UPDATE clinic_settings
SET
  max_sessions_per_package = 36,
  updated_at = NOW()
WHERE max_sessions_per_package = 35;

ALTER TABLE clinic_settings
  ADD CONSTRAINT chk_clinic_settings_max_sessions CHECK (max_sessions_per_package IN (35, 36)),
  ADD CONSTRAINT chk_clinic_settings_payment_deadline_days CHECK (payment_deadline_days BETWEEN 1 AND 365),
  ADD CONSTRAINT chk_clinic_settings_free_consultation_days CHECK (free_consultation_days BETWEEN 0 AND 365);

-- ============================================================================
-- 4. EECP MACHINES CABIN LINKAGE & PATIENTS DOCTOR/CONSULTATION FIELDS
-- ============================================================================

ALTER TABLE eecp_machines
  ADD COLUMN IF NOT EXISTS cabin_id TEXT REFERENCES cabins(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS model TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS serial_number TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    WHERE t.relname = 'eecp_machines'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) LIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE eecp_machines DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE eecp_machines
  ADD CONSTRAINT chk_eecp_machines_status CHECK (status IN ('Available', 'In Use', 'Maintenance', 'Inactive'));

UPDATE eecp_machines m
SET cabin_id = c.id
FROM cabins c
WHERE c.cabin_name = m.room
  AND m.cabin_id IS NULL;

ALTER TABLE patients
  ADD COLUMN IF NOT EXISTS assigned_doctor_record_id TEXT REFERENCES doctors(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS first_consultation_date TEXT;

UPDATE patients p
SET assigned_doctor_record_id = d.id
FROM doctors d
WHERE d.legacy_staff_id = p.assigned_doctor_id
  AND p.assigned_doctor_record_id IS NULL;

UPDATE patients p
SET first_consultation_date = sub.first_date
FROM (
  SELECT patient_id, MIN(appointment_date) AS first_date
  FROM appointments
  WHERE appointment_type = 'Doctor Consultation'
    AND status NOT IN ('Cancelled', 'No Show')
  GROUP BY patient_id
) sub
WHERE p.id = sub.patient_id
  AND p.first_consultation_date IS NULL;

-- ============================================================================
-- 5. VERSIONED EECP TREATMENTS & UNIFIED SERVICE ENROLLMENTS
-- ============================================================================

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    WHERE t.relname = 'eecp_treatments'
      AND c.contype = 'c'
      AND (
        pg_get_constraintdef(c.oid) LIKE '%total_sessions_target%'
        OR pg_get_constraintdef(c.oid) LIKE '%completed_sessions_count%'
      )
  LOOP
    EXECUTE format('ALTER TABLE eecp_treatments DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE eecp_treatments
  ADD COLUMN IF NOT EXISTS protocol_version INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS doctor_id TEXT REFERENCES doctors(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS payment_deadline_date TEXT,
  ADD COLUMN IF NOT EXISTS original_payment_deadline_date TEXT,
  ADD COLUMN IF NOT EXISTS service_enrollment_id TEXT;

-- Preserve historical 35-session treatments as protocol_version = 1 while permitting 36-session v2 treatments
ALTER TABLE eecp_treatments
  ADD CONSTRAINT chk_eecp_treatments_protocol_version CHECK (protocol_version IN (1, 2)),
  ADD CONSTRAINT chk_eecp_treatments_total_target CHECK (total_sessions_target IN (35, 36)),
  ADD CONSTRAINT chk_eecp_treatments_completed_bound CHECK (completed_sessions_count BETWEEN 0 AND total_sessions_target);

UPDATE eecp_treatments t
SET
  protocol_version = CASE WHEN t.total_sessions_target >= 36 THEN 2 ELSE 1 END,
  doctor_id = COALESCE(t.doctor_id, (SELECT d.id FROM doctors d WHERE d.legacy_staff_id = t.assigned_doctor_id LIMIT 1)),
  payment_deadline_date = COALESCE(t.payment_deadline_date, (t.start_date::date + INTERVAL '45 days')::date::text),
  original_payment_deadline_date = COALESCE(t.original_payment_deadline_date, (t.start_date::date + INTERVAL '45 days')::date::text);

CREATE TABLE IF NOT EXISTS service_enrollments (
  id TEXT PRIMARY KEY,
  enrollment_code TEXT NOT NULL UNIQUE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  service_type TEXT NOT NULL CHECK (service_type IN ('EECP', 'DETOX', 'DIET_CARD')),
  legacy_treatment_id TEXT UNIQUE REFERENCES eecp_treatments(id) ON DELETE RESTRICT,
  assigned_doctor_id TEXT REFERENCES doctors(id) ON DELETE SET NULL,
  legacy_doctor_staff_id TEXT REFERENCES staff_profiles(id) ON DELETE SET NULL,
  package_fee_paisa INTEGER NOT NULL CHECK (package_fee_paisa >= 0),
  discount_paisa INTEGER NOT NULL DEFAULT 0 CHECK (discount_paisa >= 0 AND discount_paisa <= package_fee_paisa),
  net_package_paisa INTEGER NOT NULL CHECK (net_package_paisa = package_fee_paisa - discount_paisa),
  start_date TEXT NOT NULL,
  expected_completion_date TEXT NOT NULL,
  payment_deadline_date TEXT NOT NULL,
  original_payment_deadline_date TEXT NOT NULL,
  payment_deadline_extended_at TIMESTAMPTZ,
  payment_deadline_extension_reason TEXT NOT NULL DEFAULT '',
  payment_deadline_extended_by TEXT,
  target_sessions INTEGER,
  completed_sessions_count INTEGER NOT NULL DEFAULT 0 CHECK (completed_sessions_count >= 0),
  protocol_version INTEGER NOT NULL DEFAULT 2 CHECK (protocol_version IN (1, 2)),
  status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Planned', 'Active', 'On Hold', 'Completed', 'Discontinued')),
  notes TEXT NOT NULL DEFAULT '',
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_service_enrollment_target_sessions CHECK (
    (service_type = 'EECP' AND target_sessions IN (35, 36))
    OR (service_type = 'DETOX' AND target_sessions BETWEEN 20 AND 25)
    OR (service_type = 'DIET_CARD' AND (target_sessions IS NULL OR target_sessions >= 0))
  ),
  CONSTRAINT chk_service_enrollment_completed_bound CHECK (
    target_sessions IS NULL OR completed_sessions_count <= target_sessions
  )
);

-- Backfill all existing eecp_treatments into service_enrollments preserving IDs 1:1
INSERT INTO service_enrollments (
  id, enrollment_code, patient_id, service_type, legacy_treatment_id,
  assigned_doctor_id, legacy_doctor_staff_id, package_fee_paisa, discount_paisa, net_package_paisa,
  start_date, expected_completion_date, payment_deadline_date, original_payment_deadline_date,
  target_sessions, completed_sessions_count, protocol_version, status, notes, completed_at, created_at, updated_at
)
SELECT
  t.id,
  t.treatment_code,
  t.patient_id,
  'EECP',
  t.id,
  t.doctor_id,
  t.assigned_doctor_id,
  t.package_fee_paisa,
  t.discount_paisa,
  t.net_package_paisa,
  t.start_date,
  t.expected_completion_date,
  COALESCE(t.payment_deadline_date, (t.start_date::date + INTERVAL '45 days')::date::text),
  COALESCE(t.original_payment_deadline_date, (t.start_date::date + INTERVAL '45 days')::date::text),
  t.total_sessions_target,
  t.completed_sessions_count,
  t.protocol_version,
  t.status,
  'Migrated from EECP treatment package',
  t.completed_at,
  t.created_at,
  t.updated_at
FROM eecp_treatments t
ON CONFLICT (id) DO NOTHING;

UPDATE eecp_treatments t
SET service_enrollment_id = se.id
FROM service_enrollments se
WHERE se.legacy_treatment_id = t.id
  AND t.service_enrollment_id IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_eecp_treatments_service_enrollment'
  ) THEN
    ALTER TABLE eecp_treatments
      ADD CONSTRAINT fk_eecp_treatments_service_enrollment
      FOREIGN KEY (service_enrollment_id) REFERENCES service_enrollments(id) ON DELETE SET NULL;
  END IF;
END $$;

-- ============================================================================
-- 6. EECP SESSIONS (1..36 + PROTOCOL V2 20m / 40m / 60m DURATION CHECK)
-- ============================================================================

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    WHERE t.relname = 'eecp_sessions'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) LIKE '%session_number%'
  LOOP
    EXECUTE format('ALTER TABLE eecp_sessions DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;
END $$;

ALTER TABLE eecp_sessions
  ADD COLUMN IF NOT EXISTS protocol_version INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS expected_duration_minutes INTEGER,
  ADD COLUMN IF NOT EXISTS doctor_record_id TEXT REFERENCES doctors(id) ON DELETE SET NULL;

UPDATE eecp_sessions s
SET
  doctor_record_id = COALESCE(s.doctor_record_id, (SELECT d.id FROM doctors d WHERE d.legacy_staff_id = s.doctor_id LIMIT 1)),
  expected_duration_minutes = COALESCE(
    s.expected_duration_minutes,
    CASE
      WHEN s.protocol_version >= 2 THEN
        CASE WHEN s.session_number = 1 THEN 20 WHEN s.session_number = 2 THEN 40 ELSE 60 END
      ELSE 60
    END
  );

ALTER TABLE eecp_sessions
  ADD CONSTRAINT chk_eecp_sessions_protocol_version CHECK (protocol_version IN (1, 2)),
  ADD CONSTRAINT chk_eecp_sessions_number CHECK (session_number BETWEEN 1 AND 36),
  ADD CONSTRAINT chk_eecp_sessions_v2_duration CHECK (
    protocol_version = 1
    OR expected_duration_minutes = CASE
      WHEN session_number = 1 THEN 20
      WHEN session_number = 2 THEN 40
      ELSE 60
    END
  );

-- ============================================================================
-- 7. APPOINTMENTS EXPANSION (NULLABLE machine_id FOR NON-EECP + CONSULTATION FEE)
-- ============================================================================

ALTER TABLE appointments ALTER COLUMN machine_id DROP NOT NULL;

ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS cabin_id TEXT REFERENCES cabins(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS doctor_record_id TEXT REFERENCES doctors(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS service_enrollment_id TEXT REFERENCES service_enrollments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS service_type TEXT,
  ADD COLUMN IF NOT EXISTS session_number INTEGER,
  ADD COLUMN IF NOT EXISTS fee_policy_applied TEXT,
  ADD COLUMN IF NOT EXISTS consultation_fee_paisa INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fee_waived BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS fee_waiver_reason TEXT NOT NULL DEFAULT '';

UPDATE appointments a
SET
  cabin_id = COALESCE(a.cabin_id, m.cabin_id),
  doctor_record_id = COALESCE(a.doctor_record_id, (SELECT d.id FROM doctors d WHERE d.legacy_staff_id = a.doctor_id LIMIT 1)),
  service_enrollment_id = COALESCE(a.service_enrollment_id, a.treatment_id),
  service_type = COALESCE(
    a.service_type,
    CASE
      WHEN a.appointment_type = 'EECP Session' THEN 'EECP'
      WHEN a.appointment_type = 'Doctor Consultation' THEN 'CONSULTATION'
      ELSE 'CONSULTATION'
    END
  ),
  fee_policy_applied = COALESCE(
    a.fee_policy_applied,
    CASE WHEN a.appointment_type = 'EECP Session' THEN 'Not Applicable' ELSE NULL END
  )
FROM eecp_machines m
WHERE m.id = a.machine_id;

-- Handle rows where machine_id is already NULL without joining m
UPDATE appointments a
SET
  doctor_record_id = COALESCE(a.doctor_record_id, (SELECT d.id FROM doctors d WHERE d.legacy_staff_id = a.doctor_id LIMIT 1)),
  service_enrollment_id = COALESCE(a.service_enrollment_id, a.treatment_id),
  service_type = COALESCE(
    a.service_type,
    CASE
      WHEN a.appointment_type = 'EECP Session' THEN 'EECP'
      ELSE 'CONSULTATION'
    END
  )
WHERE a.machine_id IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_appointments_eecp_requires_machine') THEN
    ALTER TABLE appointments
      ADD CONSTRAINT chk_appointments_eecp_requires_machine
      CHECK (appointment_type <> 'EECP Session' OR machine_id IS NOT NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_appointments_service_type') THEN
    ALTER TABLE appointments
      ADD CONSTRAINT chk_appointments_service_type
      CHECK (service_type IS NULL OR service_type IN ('EECP', 'DETOX', 'DIET_CARD', 'CONSULTATION'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_appointments_fee_policy') THEN
    ALTER TABLE appointments
      ADD CONSTRAINT chk_appointments_fee_policy
      CHECK (fee_policy_applied IS NULL OR fee_policy_applied IN ('Free First Month', 'Renewal Fee', 'Not Applicable'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_appointments_consultation_fee') THEN
    ALTER TABLE appointments
      ADD CONSTRAINT chk_appointments_consultation_fee
      CHECK (consultation_fee_paisa >= 0);
  END IF;
END $$;

-- ============================================================================
-- 8. NEW SERVICE TABLES: detox_sessions, diet_cards, diet_daily_logs
-- ============================================================================

CREATE TABLE IF NOT EXISTS detox_sessions (
  id TEXT PRIMARY KEY,
  session_code TEXT NOT NULL UNIQUE,
  enrollment_id TEXT NOT NULL REFERENCES service_enrollments(id) ON DELETE RESTRICT,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  session_number INTEGER NOT NULL CHECK (session_number BETWEEN 1 AND 25),
  session_date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  cabin_id TEXT REFERENCES cabins(id) ON DELETE SET NULL,
  doctor_id TEXT REFERENCES doctors(id) ON DELETE SET NULL,
  staff_id TEXT REFERENCES staff_profiles(id) ON DELETE SET NULL,
  detox_regimen TEXT NOT NULL DEFAULT '',
  vitals_notes TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Scheduled' CHECK (status IN ('Scheduled', 'In Progress', 'Completed', 'Cancelled', 'Missed')),
  appointment_id TEXT REFERENCES appointments(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_detox_completed_session_per_enrollment
  ON detox_sessions (enrollment_id, session_number)
  WHERE status = 'Completed';

CREATE TABLE IF NOT EXISTS diet_cards (
  id TEXT PRIMARY KEY,
  card_code TEXT NOT NULL UNIQUE,
  enrollment_id TEXT NOT NULL REFERENCES service_enrollments(id) ON DELETE RESTRICT,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  assigned_doctor_id TEXT REFERENCES doctors(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  start_date TEXT NOT NULL,
  review_date TEXT,
  end_date TEXT,
  meal_plan JSONB NOT NULL DEFAULT '{}'::jsonb,
  dietary_restrictions TEXT NOT NULL DEFAULT '',
  clinical_goals TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Planned', 'Active', 'On Hold', 'Completed', 'Discontinued')),
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS diet_daily_logs (
  id TEXT PRIMARY KEY,
  diet_card_id TEXT NOT NULL REFERENCES diet_cards(id) ON DELETE CASCADE,
  enrollment_id TEXT NOT NULL REFERENCES service_enrollments(id) ON DELETE CASCADE,
  patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  log_date TEXT NOT NULL,
  adherence_status TEXT NOT NULL CHECK (adherence_status IN ('Followed', 'Partial', 'Missed')),
  meals_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  weight_kg_tenths INTEGER CHECK (weight_kg_tenths IS NULL OR weight_kg_tenths > 0),
  bp_reading TEXT NOT NULL DEFAULT '',
  symptoms_notes TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  recorded_by_id TEXT,
  recorded_by_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_diet_daily_log_card_date
  ON diet_daily_logs (diet_card_id, log_date);

-- ============================================================================
-- 9. FINANCIAL LINKING EXPANSION: payments, installment_plans, refunds, expenses
-- ============================================================================

-- Payments: nullable treatment_id when attached to non-EECP service_enrollment or consultation appointment
ALTER TABLE payments ALTER COLUMN treatment_id DROP NOT NULL;
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS service_enrollment_id TEXT REFERENCES service_enrollments(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS service_type TEXT NOT NULL DEFAULT 'EECP',
  ADD COLUMN IF NOT EXISTS appointment_id TEXT REFERENCES appointments(id) ON DELETE SET NULL;

UPDATE payments
SET service_enrollment_id = treatment_id
WHERE service_enrollment_id IS NULL AND treatment_id IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_payments_parent_link') THEN
    ALTER TABLE payments
      ADD CONSTRAINT chk_payments_parent_link
      CHECK (service_enrollment_id IS NOT NULL OR treatment_id IS NOT NULL OR appointment_id IS NOT NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_payments_service_type') THEN
    ALTER TABLE payments
      ADD CONSTRAINT chk_payments_service_type
      CHECK (service_type IN ('EECP', 'DETOX', 'DIET_CARD', 'CONSULTATION'));
  END IF;
END $$;

-- Installment Plans: support all services + preserve legacy installments beyond 45 days
ALTER TABLE installment_plans ALTER COLUMN treatment_id DROP NOT NULL;
ALTER TABLE installment_plans
  ADD COLUMN IF NOT EXISTS service_enrollment_id TEXT REFERENCES service_enrollments(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS is_legacy BOOLEAN NOT NULL DEFAULT TRUE;

UPDATE installment_plans
SET service_enrollment_id = treatment_id
WHERE service_enrollment_id IS NULL AND treatment_id IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_installments_parent_link') THEN
    ALTER TABLE installment_plans
      ADD CONSTRAINT chk_installments_parent_link
      CHECK (service_enrollment_id IS NOT NULL OR treatment_id IS NOT NULL);
  END IF;
END $$;

-- Refunds: support all services & consultations
ALTER TABLE refunds ALTER COLUMN treatment_id DROP NOT NULL;
ALTER TABLE refunds
  ADD COLUMN IF NOT EXISTS service_enrollment_id TEXT REFERENCES service_enrollments(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS service_type TEXT NOT NULL DEFAULT 'EECP',
  ADD COLUMN IF NOT EXISTS appointment_id TEXT REFERENCES appointments(id) ON DELETE SET NULL;

UPDATE refunds
SET service_enrollment_id = treatment_id
WHERE service_enrollment_id IS NULL AND treatment_id IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_refunds_parent_link') THEN
    ALTER TABLE refunds
      ADD CONSTRAINT chk_refunds_parent_link
      CHECK (service_enrollment_id IS NOT NULL OR treatment_id IS NOT NULL OR appointment_id IS NOT NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_refunds_service_type') THEN
    ALTER TABLE refunds
      ADD CONSTRAINT chk_refunds_service_type
      CHECK (service_type IN ('EECP', 'DETOX', 'DIET_CARD', 'CONSULTATION'));
  END IF;
END $$;

-- Expenses: strict relational category_id FK with ON DELETE RESTRICT
ALTER TABLE expenses
  ADD COLUMN IF NOT EXISTS category_id TEXT REFERENCES expense_categories(id) ON DELETE RESTRICT;

UPDATE expenses e
SET category_id = ec.id
FROM expense_categories ec
WHERE ec.name = e.category
  AND e.category_id IS NULL;

-- Ensure NOT NULL on category_id once every row is backfilled
ALTER TABLE expenses ALTER COLUMN category_id SET NOT NULL;

-- ============================================================================
-- 10. INDEXES FOR NEW TABLES & COLUMNS (SYNCED WITH src/db/schema.ts)
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_cabins_type_status ON cabins (cabin_type, status);
CREATE INDEX IF NOT EXISTS idx_doctors_status ON doctors (status);
CREATE INDEX IF NOT EXISTS idx_doctors_staff_profile ON doctors (staff_profile_id);
CREATE INDEX IF NOT EXISTS idx_expense_categories_status ON expense_categories (status);
CREATE INDEX IF NOT EXISTS idx_service_enrollments_patient ON service_enrollments (patient_id);
CREATE INDEX IF NOT EXISTS idx_service_enrollments_service_status ON service_enrollments (service_type, status);
CREATE INDEX IF NOT EXISTS idx_service_enrollments_deadline ON service_enrollments (payment_deadline_date);
CREATE INDEX IF NOT EXISTS idx_detox_sessions_enrollment ON detox_sessions (enrollment_id);
CREATE INDEX IF NOT EXISTS idx_detox_sessions_date ON detox_sessions (session_date);
CREATE INDEX IF NOT EXISTS idx_diet_cards_enrollment ON diet_cards (enrollment_id);
CREATE INDEX IF NOT EXISTS idx_diet_cards_patient ON diet_cards (patient_id);
CREATE INDEX IF NOT EXISTS idx_diet_daily_logs_patient_date ON diet_daily_logs (patient_id, log_date);
CREATE INDEX IF NOT EXISTS idx_appointments_cabin_date ON appointments (cabin_id, appointment_date);
CREATE INDEX IF NOT EXISTS idx_appointments_doctor_date ON appointments (doctor_record_id, appointment_date);
CREATE INDEX IF NOT EXISTS idx_payments_enrollment ON payments (service_enrollment_id);
CREATE INDEX IF NOT EXISTS idx_installments_enrollment ON installment_plans (service_enrollment_id);
CREATE INDEX IF NOT EXISTS idx_refunds_enrollment ON refunds (service_enrollment_id);
CREATE INDEX IF NOT EXISTS idx_expenses_category ON expenses (category_id);
