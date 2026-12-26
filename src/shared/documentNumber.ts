export type DocumentSequenceType = 'RECEIPT' | 'VOUCHER';
export type DocumentPrintMode = 'a4-dual' | 'a5-single';
export type ExpenseCashSource = 'Counter Cash' | 'Petty Cash';

const DHAKA_TIMEZONE = 'Asia/Dhaka';

/**
 * Formats an ISO timestamp or Date as YYMMDD in the Asia/Dhaka business timezone.
 * Example: 2026-12-26 -> "261226"
 */
export function formatDhakaYyMmDd(input: Date | string = new Date()): string {
  const date = typeof input === 'string' ? new Date(input) : input;
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: DHAKA_TIMEZONE,
    year: '2-digit',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(safeDate);
  const year = parts.find((p) => p.type === 'year')?.value ?? '26';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}${month}${day}`;
}

/**
 * Formats an ISO timestamp or Date into separate Asia/Dhaka date and time strings for printed documents.
 */
export function formatDhakaDisplayDateTime(input: string | null | undefined): {
  date: string;
  time: string;
  yyMmDd: string;
} {
  if (!input) {
    return { date: '—', time: '—', yyMmDd: formatDhakaYyMmDd() };
  }
  // Handle HTML datetime-local strings like "2026-12-26T14:30" directly as Dhaka local time
  const localMatch = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(input.trim());
  const hasExplicitZone = /Z$|[+-]\d{2}:\d{2}$/i.test(input.trim());
  if (localMatch && !hasExplicitZone) {
    const [, yyyy, mm, dd, hhStr, minStr] = localMatch;
    const hh = Number(hhStr);
    const period = hh >= 12 ? 'PM' : 'AM';
    const hh12 = hh % 12 === 0 ? 12 : hh % 12;
    return {
      date: `${dd}/${mm}/${yyyy}`,
      time: `${String(hh12).padStart(2, '0')}:${minStr} ${period}`,
      yyMmDd: `${yyyy.slice(2)}${mm}${dd}`,
    };
  }
  const dateObj = new Date(input);
  if (Number.isNaN(dateObj.getTime())) {
    return { date: input.slice(0, 10), time: '—', yyMmDd: formatDhakaYyMmDd() };
  }
  const dateParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: DHAKA_TIMEZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).formatToParts(dateObj);
  const dd = dateParts.find((p) => p.type === 'day')?.value ?? '01';
  const mm = dateParts.find((p) => p.type === 'month')?.value ?? '01';
  const yyyy = dateParts.find((p) => p.type === 'year')?.value ?? '2026';

  const time = new Intl.DateTimeFormat('en-US', {
    timeZone: DHAKA_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(dateObj);

  return {
    date: `${dd}/${mm}/${yyyy}`,
    time,
    yyMmDd: `${yyyy.slice(2)}${mm}${dd}`,
  };
}

/**
 * Normalizes a document prefix to uppercase letters/numbers/hyphens (safe for receipt/voucher numbers).
 * Strips trailing hyphens and collapses repeats so "[PREFIX]-YYMMDD-SERIAL-STAFF" stays clean.
 */
export function normalizeDocumentPrefix(prefix: string, fallback: string): string {
  const cleaned = prefix
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || fallback;
}

/**
 * Extracts a compact staff code from a userCode or staffCode.
 * Examples: "USR-002" -> "02", "EMP-014" -> "14", "USR-105" -> "105", "STF-007" -> "07".
 */
export function extractStaffShortCode(staffCode: string | null | undefined): string {
  if (!staffCode) return '00';
  const digits = staffCode.replace(/\D+/g, '');
  if (!digits) return '00';
  const parsed = Number.parseInt(digits, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return '00';
  return String(parsed).padStart(2, '0');
}

/**
 * Formats an atomic clinic-wide Money Receipt number:
 * [PREFIX]-[YYMMDD]-[DAILY SERIAL (4 digits)]-[STAFF CODE]
 * Example: LHC-261226-0006-02
 */
export function formatReceiptNumber(params: {
  prefix: string;
  yyMmDd: string;
  dailySerial: number;
  staffCode: string | null | undefined;
}): string {
  const prefix = normalizeDocumentPrefix(params.prefix, 'LHC');
  const serial = String(Math.max(1, Math.trunc(params.dailySerial))).padStart(4, '0');
  const staff = extractStaffShortCode(params.staffCode);
  return `${prefix}-${params.yyMmDd}-${serial}-${staff}`;
}

/**
 * Formats an atomic clinic-wide Expense / Payment Voucher number:
 * [PREFIX]-[YYMMDD]-[DAILY SERIAL (4 digits)]-[STAFF CODE]
 * Example: VCH-261226-0003-02
 */
export function formatVoucherNumber(params: {
  prefix?: string;
  yyMmDd: string;
  dailySerial: number;
  staffCode: string | null | undefined;
}): string {
  const prefix = normalizeDocumentPrefix(params.prefix ?? 'VCH', 'VCH');
  const serial = String(Math.max(1, Math.trunc(params.dailySerial))).padStart(4, '0');
  const staff = extractStaffShortCode(params.staffCode);
  return `${prefix}-${params.yyMmDd}-${serial}-${staff}`;
}

export interface ReceiptBalanceReconciliation {
  previousBalancePaisa: number;
  cashPaidTodayPaisa: number;
  remainingDuePaisa: number;
  isReconciled: boolean;
  paymentBadge: 'PAID' | 'DUE';
}

/**
 * Reconciles integer paisa receipt figures and guarantees:
 *   Remaining Due = Previous Balance - Cash Paid Today
 * For pending/unverified payments, callers pass verifiedApplied=false so the receipt displays
 * the current verified balance without silently treating pending cash as settled.
 */
export function reconcileReceiptBalances(params: {
  previousBalancePaisa: number;
  amountPaisa: number;
  reportedRemainingPaisa?: number;
  isVerified: boolean;
}): ReceiptBalanceReconciliation {
  const previousBalancePaisa = Math.max(0, Math.round(params.previousBalancePaisa));
  const cashPaidTodayPaisa = Math.max(0, Math.round(params.amountPaisa));

  if (!params.isVerified) {
    return {
      previousBalancePaisa,
      cashPaidTodayPaisa,
      remainingDuePaisa: previousBalancePaisa,
      isReconciled: true,
      paymentBadge: previousBalancePaisa === 0 ? 'PAID' : 'DUE',
    };
  }

  const expectedRemaining = previousBalancePaisa - cashPaidTodayPaisa;
  const reportedRemaining =
    params.reportedRemainingPaisa === undefined
      ? expectedRemaining
      : Math.round(params.reportedRemainingPaisa);

  const isReconciled = expectedRemaining >= 0 && reportedRemaining === expectedRemaining;
  const remainingDuePaisa = Math.max(0, expectedRemaining);

  return {
    previousBalancePaisa,
    cashPaidTodayPaisa,
    remainingDuePaisa,
    isReconciled,
    paymentBadge: remainingDuePaisa === 0 ? 'PAID' : 'DUE',
  };
}
