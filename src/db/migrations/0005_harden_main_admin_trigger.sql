-- LID Heart Center ERP — Harden Main Admin / SUPER_ADMIN Protection Trigger (0005)
--
-- Fixes databases where protect_main_admin_account() still contains the legacy
-- 0001_initial_schema.sql check (NEW.role <> 'MAIN_ADMIN') after users.role was
-- migrated to 'SUPER_ADMIN'.
--
-- Safety guarantees:
-- - Uses CREATE OR REPLACE FUNCTION so protection is never dropped or disabled.
-- - Uses CREATE OR REPLACE TRIGGER (PostgreSQL 14+) only if the INSERT event bit
--   is missing; never executes DROP TRIGGER or DISABLE TRIGGER.
-- - Enforces full SUPER_ADMIN invariants: blocks deletion, deactivation, demotion,
--   ownership removal, and creation/promotion of any second SUPER_ADMIN account.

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

  -- Bit 4 in pg_trigger.tgtype is INSERT; add INSERT coverage atomically without dropping
  IF trig_type IS NULL OR (trig_type & 4) = 0 THEN
    CREATE OR REPLACE TRIGGER trg_protect_main_admin
      BEFORE INSERT OR UPDATE OR DELETE ON users
      FOR EACH ROW EXECUTE FUNCTION protect_main_admin_account();
  END IF;
END $$;
