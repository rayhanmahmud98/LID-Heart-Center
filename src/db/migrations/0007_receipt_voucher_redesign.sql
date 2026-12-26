-- LID Heart Center ERP — Money Receipt & Expense Voucher Redesign Migration (0007)
-- Adds:
--   1. Atomic clinic-wide daily document sequence counters (`document_sequences`).
--   2. Receipt & voucher audit metadata (`print_count`, `last_printed_at`, staff short codes,
--      optional referring doctor snapshot, expense `cash_source`, optional `payee_phone`).
--   3. Admin-configurable clinic document branding & print-mode settings on `clinic_settings`.

-- 1. Atomic clinic-wide daily counter table (shared across all staff, resets per Asia/Dhaka YYMMDD)
CREATE TABLE IF NOT EXISTS document_sequences (
  doc_type TEXT NOT NULL,
  business_date TEXT NOT NULL,
  last_serial INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (doc_type, business_date)
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_document_sequences_doc_type'
  ) THEN
    ALTER TABLE document_sequences
      ADD CONSTRAINT chk_document_sequences_doc_type
      CHECK (doc_type IN ('RECEIPT', 'VOUCHER'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_document_sequences_last_serial_nonneg'
  ) THEN
    ALTER TABLE document_sequences
      ADD CONSTRAINT chk_document_sequences_last_serial_nonneg
      CHECK (last_serial >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_document_sequences_business_date'
  ) THEN
    ALTER TABLE document_sequences
      ADD CONSTRAINT chk_document_sequences_business_date
      CHECK (business_date ~ '^[0-9]{6}$');
  END IF;
END $$;

-- 2. Payments: receipt staff code snapshot, optional referring doctor, reprint tracking
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS received_by_code TEXT,
  ADD COLUMN IF NOT EXISTS referring_doctor_name TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS print_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_printed_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_payments_print_count_nonneg'
  ) THEN
    ALTER TABLE payments
      ADD CONSTRAINT chk_payments_print_count_nonneg
      CHECK (print_count >= 0);
  END IF;
END $$;

-- 3. Expenses: cash source, payee phone, prepared-by staff code snapshot, reprint tracking
ALTER TABLE expenses
  ADD COLUMN IF NOT EXISTS cash_source TEXT NOT NULL DEFAULT 'Counter Cash',
  ADD COLUMN IF NOT EXISTS payee_phone TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS recorded_by_code TEXT,
  ADD COLUMN IF NOT EXISTS print_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_printed_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_expenses_cash_source'
  ) THEN
    ALTER TABLE expenses
      ADD CONSTRAINT chk_expenses_cash_source
      CHECK (cash_source IN ('Counter Cash', 'Petty Cash'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_expenses_print_count_nonneg'
  ) THEN
    ALTER TABLE expenses
      ADD CONSTRAINT chk_expenses_print_count_nonneg
      CHECK (print_count >= 0);
  END IF;
END $$;

-- 4. Clinic settings: configurable document branding, footers, signature labels, and print mode
ALTER TABLE clinic_settings
  ADD COLUMN IF NOT EXISTS logo_url TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS voucher_prefix TEXT NOT NULL DEFAULT 'VCH',
  ADD COLUMN IF NOT EXISTS receipt_header_subtitle TEXT NOT NULL DEFAULT 'Non-Invasive Cardiology & EECP Center',
  ADD COLUMN IF NOT EXISTS receipt_footer_text TEXT NOT NULL DEFAULT 'Thank you for your payment. Please keep this official cash receipt for your records.',
  ADD COLUMN IF NOT EXISTS voucher_footer_text TEXT NOT NULL DEFAULT 'Official clinic disbursement voucher. Attach supporting bills/invoices to the Audit Copy.',
  ADD COLUMN IF NOT EXISTS default_print_mode TEXT NOT NULL DEFAULT 'a4-dual',
  ADD COLUMN IF NOT EXISTS receipt_signature_label TEXT NOT NULL DEFAULT 'Authorized Signature & Seal',
  ADD COLUMN IF NOT EXISTS voucher_prepared_label TEXT NOT NULL DEFAULT 'PREPARED BY',
  ADD COLUMN IF NOT EXISTS voucher_received_label TEXT NOT NULL DEFAULT 'RECEIVED BY',
  ADD COLUMN IF NOT EXISTS voucher_approved_label TEXT NOT NULL DEFAULT 'APPROVED BY';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_clinic_settings_default_print_mode'
  ) THEN
    ALTER TABLE clinic_settings
      ADD CONSTRAINT chk_clinic_settings_default_print_mode
      CHECK (default_print_mode IN ('a4-dual', 'a5-single'));
  END IF;
END $$;
