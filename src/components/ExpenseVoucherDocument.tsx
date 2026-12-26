import { formatBdt } from '../shared/money.ts';
import type { DocumentPrintMode, ExpenseCashSource, ExpenseStatus } from '../shared/types.ts';

export interface ExpenseVoucherDocumentData {
  expenseId: string;
  clinicName: string;
  clinicAddress: string;
  clinicPhone: string;
  clinicEmail?: string;
  logoUrl: string;
  receiptHeaderSubtitle: string;
  voucherFooterText: string;
  voucherPreparedLabel: string;
  voucherReceivedLabel: string;
  voucherApprovedLabel: string;
  defaultPrintMode: DocumentPrintMode;
  currencySymbol: string;
  voucherNumber: string;
  expenseCode: string;
  expenseDate: string;
  category: string;
  cashSource: ExpenseCashSource;
  paidTo: string;
  payeePhone: string;
  description: string;
  reference: string;
  amountPaisa: number;
  amountInWords: string;
  status: ExpenseStatus;
  preparedByName: string;
  preparedByStaffId: string;
  approvedByName: string | null;
  approvedDate: string | null;
  printCount: number;
  isReprint: boolean;
  lastPrintedAt: string | null;
}

interface ExpenseVoucherDocumentProps {
  data: ExpenseVoucherDocumentData;
  copyLabel: string;
  fallbackLogoUrl?: string;
}

function formatAmount(paisa: number, symbol: string): string {
  const formatted = formatBdt(paisa);
  if (symbol && symbol !== '৳') {
    return formatted.replace('৳', symbol);
  }
  return formatted;
}

export function ExpenseVoucherDocument({
  data,
  copyLabel,
  fallbackLogoUrl,
}: ExpenseVoucherDocumentProps) {
  const resolvedLogo = data.logoUrl?.trim() || fallbackLogoUrl || '';

  const statusClasses =
    data.status === 'Approved'
      ? 'border-emerald-800 text-emerald-900 bg-emerald-50'
      : data.status === 'Rejected'
        ? 'border-[#DC2626] text-[#991b1b] bg-red-50'
        : 'border-amber-700 text-amber-900 bg-amber-50';

  return (
    <article className="flex flex-col justify-between h-full text-slate-900 select-text bg-white">
      <div className="space-y-3">
        {/* Copy & Print Status Strip */}
        <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-200">
          <span className="font-mono text-[8pt] font-bold uppercase tracking-[0.1em] text-slate-900 border border-slate-900 px-2 py-0.5 rounded-sm">
            {copyLabel}
          </span>
          <span
            className={`font-mono text-[7.5pt] font-bold uppercase tracking-[0.1em] px-2 py-0.5 rounded-sm border ${
              data.isReprint
                ? 'border-slate-900 bg-slate-900 text-white'
                : 'border-slate-400 text-slate-700'
            }`}
            data-testid="voucher-original-reprint-badge"
          >
            {data.isReprint ? 'REPRINT' : 'ORIGINAL'}
          </span>
        </div>

        {/* Dynamic Clinic Header (matches Money Receipt shell) */}
        <header className="flex items-start justify-between gap-2.5 pb-2.5 border-b-2 border-[#DC2626]">
          <div className="flex items-start gap-2.5 min-w-0">
            {resolvedLogo ? (
              <div className="w-[14mm] h-[14mm] p-0.5 rounded border border-slate-200 bg-white flex items-center justify-center shrink-0">
                <img
                  src={resolvedLogo}
                  alt={`${data.clinicName} logo`}
                  className="w-full h-full object-contain"
                />
              </div>
            ) : null}
            <div className="min-w-0">
              <h1 className="font-display text-[12.5pt] leading-[1.15] font-extrabold text-[#DC2626] tracking-tight break-words">
                {data.clinicName}
              </h1>
              {data.receiptHeaderSubtitle && (
                <div className="text-[7pt] font-semibold uppercase tracking-[0.06em] text-slate-700 mt-0.5">
                  {data.receiptHeaderSubtitle}
                </div>
              )}
              <p className="text-[7pt] leading-[1.28] text-slate-600 mt-0.5 break-words">
                {data.clinicAddress}
              </p>
              <p className="text-[7pt] leading-[1.28] text-slate-700 font-mono">
                Tel: {data.clinicPhone}
              </p>
            </div>
          </div>

          <div className="text-right shrink-0">
            <div className="font-display text-[10pt] font-extrabold uppercase tracking-[0.06em] text-slate-900">
              Payment Voucher
            </div>
            <div className="text-[6.5pt] uppercase tracking-[0.08em] text-slate-500 mt-1">
              Voucher No.
            </div>
            <div className="font-mono text-[8.3pt] font-bold text-[#DC2626] leading-tight">
              {data.voucherNumber}
            </div>
          </div>
        </header>

        {/* Voucher Metadata Grid */}
        <section className="border border-slate-300 rounded-sm overflow-hidden text-[7.8pt]">
          <div className="grid grid-cols-[1.25fr_1fr] divide-x divide-slate-300">
            <div className="p-2 space-y-1">
              <div className="grid grid-cols-[17mm_1fr] gap-1 items-baseline">
                <span className="text-[6.8pt] font-semibold uppercase tracking-wide text-slate-500">
                  Paid To
                </span>
                <span className="font-bold text-[8.6pt] text-slate-950 leading-tight break-words">
                  {data.paidTo}
                </span>
              </div>
              <div className="grid grid-cols-[17mm_1fr] gap-1 items-baseline">
                <span className="text-[6.8pt] font-semibold uppercase tracking-wide text-slate-500">
                  Category
                </span>
                <span className="font-semibold text-slate-800 break-words">{data.category}</span>
              </div>
              <div className="grid grid-cols-[17mm_1fr] gap-1 items-baseline">
                <span className="text-[6.8pt] font-semibold uppercase tracking-wide text-slate-500">
                  Cash Src.
                </span>
                <span
                  className="font-mono font-bold text-slate-900"
                  data-testid="voucher-cash-source"
                >
                  {data.cashSource}
                </span>
              </div>
            </div>

            <div className="p-2 space-y-1">
              <div className="grid grid-cols-[15mm_1fr] gap-1 items-baseline">
                <span className="text-[6.8pt] font-semibold uppercase tracking-wide text-slate-500">
                  Date
                </span>
                <span className="font-mono font-semibold text-slate-900">{data.expenseDate}</span>
              </div>
              <div className="grid grid-cols-[15mm_1fr] gap-1 items-baseline">
                <span className="text-[6.8pt] font-semibold uppercase tracking-wide text-slate-500">
                  Bill Ref.
                </span>
                <span className="font-mono text-slate-800 break-all">
                  {data.reference || '—'}
                </span>
              </div>
              <div className="pt-1 flex justify-end">
                <span
                  className={`inline-block font-mono text-[7pt] font-extrabold uppercase tracking-[0.08em] px-2 py-0.5 border rounded-sm ${statusClasses}`}
                  data-testid="voucher-status-badge"
                >
                  {data.status}
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Particulars / Description */}
        <section className="space-y-2">
          <div className="border border-slate-400 rounded-sm overflow-hidden">
            <div className="bg-slate-100 border-b border-slate-400 px-2.5 py-1 flex items-center justify-between text-[7.2pt] font-bold uppercase tracking-wider text-slate-700">
              <span>Particulars / Description</span>
              <span className="w-[34mm] text-right">Amount ({data.currencySymbol || '৳'})</span>
            </div>
            <div className="grid grid-cols-[1fr_36mm] divide-x divide-slate-300 min-h-[28mm]">
              <div className="p-2.5 text-[8.3pt] leading-[1.4] text-slate-900 break-words">
                {data.description}
              </div>
              <div className="p-2.5 flex items-start justify-end font-mono tabular-nums font-extrabold text-[10pt] text-slate-950">
                {formatAmount(data.amountPaisa, data.currencySymbol)}
              </div>
            </div>
            <div className="bg-slate-50 border-t-2 border-slate-900 px-2.5 py-2 flex items-center justify-between gap-2">
              <span className="font-bold uppercase text-[7.6pt] tracking-wider text-slate-800">
                Total Disbursement
              </span>
              <span className="font-mono tabular-nums font-extrabold text-[11pt] text-[#DC2626]">
                {formatAmount(data.amountPaisa, data.currencySymbol)}
              </span>
            </div>
          </div>

          <div className="border border-slate-300 bg-slate-50/70 rounded-sm px-2.5 py-2 text-[7.8pt] leading-[1.35]">
            <span className="font-semibold uppercase tracking-wide text-[6.8pt] text-slate-500 mr-1.5">
              Amount in Words:
            </span>
            <strong className="text-slate-950">{data.amountInWords}</strong>
          </div>
        </section>
      </div>

      {/* Three-Part Signature Footer: PREPARED BY | RECEIVED BY | APPROVED BY */}
      <footer className="space-y-2.5 pt-2">
        <div
          className="grid grid-cols-3 gap-3 items-end pt-3"
          data-testid="voucher-signature-grid"
        >
          {/* 1. Prepared By */}
          <div className="flex flex-col">
            <div className="h-[16mm]" />
            <div className="border-t border-slate-900 pt-1 text-center">
              <div className="text-[6.8pt] font-extrabold uppercase tracking-[0.07em] text-slate-900">
                {data.voucherPreparedLabel}
              </div>
              <div className="text-[7.2pt] font-semibold text-slate-900 leading-tight mt-0.5 truncate">
                {data.preparedByName}
              </div>
              <div className="font-mono text-[6.4pt] text-slate-600">
                ID: {data.preparedByStaffId}
              </div>
            </div>
          </div>

          {/* 2. Received By (Payee Signature + Phone Number) */}
          <div className="flex flex-col">
            <div className="h-[16mm]" />
            <div className="border-t border-slate-900 pt-1 text-center">
              <div className="text-[6.8pt] font-extrabold uppercase tracking-[0.07em] text-slate-900">
                {data.voucherReceivedLabel}
              </div>
              <div className="text-[7pt] text-slate-700 leading-tight mt-0.5 truncate">
                Payee Signature
              </div>
              <div className="font-mono text-[6.4pt] text-slate-700">
                Ph: {data.payeePhone || '______________'}
              </div>
            </div>
          </div>

          {/* 3. Approved By (Real DB approver only, never invented) */}
          <div className="flex flex-col">
            <div className="h-[16mm]" />
            <div className="border-t border-slate-900 pt-1 text-center">
              <div className="text-[6.8pt] font-extrabold uppercase tracking-[0.07em] text-slate-900">
                {data.voucherApprovedLabel}
              </div>
              <div className="text-[7.2pt] font-semibold text-slate-900 leading-tight mt-0.5 truncate">
                {data.approvedByName ?? 'Pending Approval'}
              </div>
              <div className="font-mono text-[6.4pt] text-slate-600">
                {data.approvedDate ? `Date: ${data.approvedDate}` : 'Authorized Sign.'}
              </div>
            </div>
          </div>
        </div>

        <div className="border-t border-slate-200 pt-1.5 flex items-center justify-between gap-2 text-[6.5pt] text-slate-500 font-mono">
          <span>Ref: {data.expenseCode}</span>
          <span className="font-sans text-center flex-1 text-slate-600">
            {data.voucherFooterText}
          </span>
          <span>Copies: {data.printCount}</span>
        </div>
      </footer>
    </article>
  );
}
