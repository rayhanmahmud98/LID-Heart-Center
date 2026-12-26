-- LID Heart Center ERP — Multi-Super-Admin Hierarchy & Permission Versioning (0006)
--
-- Objectives:
-- 1. Add users.permission_version (default 1) to track live RBAC updates across active sessions.
-- 2. Drop uq_single_super_admin so multiple SUPER_ADMIN accounts (Primary + Secondary) can exist.
--    uq_single_main_admin (UNIQUE (is_main_admin) WHERE is_main_admin = TRUE) remains in place so
--    EXACTLY ONE Primary Super Admin (clinic owner) can ever exist.
-- 3. Atomically replace protect_main_admin_account() (without dropping or disabling the trigger):
--    - Primary Super Admin (is_main_admin = TRUE): cannot be deleted, deactivated, demoted, or
--      have ownership removed.
--    - Single Primary invariant: no second row may have is_main_admin = TRUE.
--    - Secondary Super Admin (role = 'SUPER_ADMIN' AND is_main_admin = FALSE):
--      * Cannot be hard-deleted (must be deactivated via status = 'Inactive').
--      * Cannot be promoted to Primary (is_main_admin = TRUE) or demoted to a lower role.
--      * Can be deactivated / reactivated by Primary Super Admin.
--    - Last active SUPER_ADMIN invariant: cannot deactivate the last active SUPER_ADMIN.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS permission_version INTEGER NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = current_schema()
      AND t.relname = 'users'
      AND c.conname = 'chk_users_permission_version_positive'
  ) THEN
    ALTER TABLE users
      ADD CONSTRAINT chk_users_permission_version_positive
      CHECK (permission_version >= 1);
  END IF;
END $$;

DROP INDEX IF EXISTS uq_single_super_admin;

CREATE OR REPLACE FUNCTION protect_main_admin_account()
RETURNS TRIGGER AS $$
DECLARE
  other_primary_id TEXT;
  other_active_super_count INTEGER;
BEGIN
  -- Never allow hard deletion of Primary or Secondary SUPER_ADMIN accounts.
  -- Secondary Super Admins must be deactivated (status = 'Inactive') to preserve audit trails.
  IF TG_OP = 'DELETE' AND (OLD.is_main_admin = TRUE OR OLD.role = 'SUPER_ADMIN') THEN
    RAISE EXCEPTION 'SUPER_ADMIN accounts cannot be deleted. Deactivate Secondary Super Admin instead.';
  END IF;

  -- Protect the single Primary Super Admin (clinic owner) row from deactivation, demotion, or ownership loss.
  IF TG_OP = 'UPDATE' AND OLD.is_main_admin = TRUE THEN
    IF NEW.status <> 'Active' OR NEW.role <> 'SUPER_ADMIN' OR NEW.is_main_admin = FALSE THEN
      RAISE EXCEPTION 'Primary Super Admin account cannot be deactivated, demoted, or have ownership removed.';
    END IF;
  END IF;

  -- Enforce that Secondary Super Admins cannot be promoted to Primary or demoted to a lower role,
  -- and that the last active SUPER_ADMIN cannot be deactivated (serialized with advisory lock).
  IF TG_OP = 'UPDATE' AND OLD.role = 'SUPER_ADMIN' AND OLD.is_main_admin = FALSE THEN
    IF NEW.is_main_admin = TRUE THEN
      RAISE EXCEPTION 'Secondary Super Admin cannot be promoted to Primary Super Admin.';
    END IF;
    IF NEW.role <> 'SUPER_ADMIN' THEN
      RAISE EXCEPTION 'Secondary Super Admin cannot be demoted. Deactivate the account instead.';
    END IF;
    IF NEW.status <> 'Active' AND OLD.status = 'Active' THEN
      PERFORM pg_advisory_xact_lock(hashtext('lid_super_admin_setup'));
      SELECT COUNT(*)::INTEGER INTO other_active_super_count
      FROM users
      WHERE role = 'SUPER_ADMIN'
        AND status = 'Active'
        AND id <> NEW.id;
      IF other_active_super_count < 1 THEN
        RAISE EXCEPTION 'Cannot deactivate the last active Super Admin account.';
      END IF;
    END IF;
  END IF;

  -- Enforce single Primary Super Admin (is_main_admin = TRUE) invariant on INSERT and UPDATE.
  IF (TG_OP = 'INSERT' OR TG_OP = 'UPDATE') AND NEW.is_main_admin = TRUE THEN
    IF NEW.role <> 'SUPER_ADMIN' THEN
      RAISE EXCEPTION 'Primary Super Admin must hold role SUPER_ADMIN.';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('lid_super_admin_setup'));
    SELECT id INTO other_primary_id
    FROM users
    WHERE is_main_admin = TRUE
      AND id <> NEW.id
    LIMIT 1;
    IF other_primary_id IS NOT NULL THEN
      RAISE EXCEPTION 'Unauthorized creation of additional Primary Super Admin account is blocked.';
    END IF;
  END IF;

  -- CRITICAL: In PostgreSQL BEFORE DELETE triggers, NEW is NULL.
  -- Returning NULL silently cancels the DELETE for non-SUPER_ADMIN rows.
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE
  trig_type SMALLINT;
BEGIN
  SELECT tg.tgtype INTO trig_type
  FROM pg_trigger tg
  JOIN pg_class t ON t.oid = tg.tgrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = current_schema()
    AND t.relname = 'users'
    AND tg.tgname = 'trg_protect_main_admin'
    AND NOT tg.tgisinternal;

  -- pg_trigger.tgtype event bits: INSERT = 4, DELETE = 8, UPDATE = 16 (all three = 28).
  -- Atomically ensure full INSERT | UPDATE | DELETE coverage without dropping or disabling the trigger.
  IF trig_type IS NULL OR (trig_type & 28) <> 28 THEN
    CREATE OR REPLACE TRIGGER trg_protect_main_admin
      BEFORE INSERT OR UPDATE OR DELETE ON users
      FOR EACH ROW EXECUTE FUNCTION protect_main_admin_account();
  END IF;
END $$;
