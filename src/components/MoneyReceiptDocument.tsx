import { formatBdt } from '../shared/money.ts';
import type { DocumentPrintMode } from '../shared/types.ts';

export interface MoneyReceiptDocumentData {
  paymentId: string;
  clinicName: string;
  clinicAddress: string;
  clinicPhone: string;
  clinicEmail?: string;
  logoUrl: string;
  receiptHeaderSubtitle: string;
  receiptFooterText: string;
  receiptSignatureLabel: string;
  defaultPrintMode: DocumentPrintMode;
  currencySymbol: string;
  receiptNumber: string;
  paymentCode: string;
  patientName: string;
  patientCode: string;
  patientPhone: string;
  patientAge: number | null;
  patientGender: string;
  referringDoctorName: string;
  serviceType?: string;
  paymentDatetime: string;
  paymentDate: string;
  paymentTime: string;
  amountPaisa: number;
  cashPaidTodayPaisa: number;
  amountInWords: string;
  previousBalancePaisa: number;
  remainingBalancePaisa: number;
  isReconciled: boolean;
  paymentBadge: 'PAID' | 'DUE';
  verificationStatus: string;
  receivedByName: string;
  receivedByStaffId: string;
  printCount: number;
  isReprint: boolean;
  lastPrintedAt: string | null;
}

interface MoneyReceiptDocumentProps {
  data: MoneyReceiptDocumentData;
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

export function MoneyReceiptDocument({
  data,
  copyLabel,
  fallbackLogoUrl,
}: MoneyReceiptDocumentProps) {
  const resolvedLogo = data.logoUrl?.trim() || fallbackLogoUrl || '';
  const ageSex = [
    data.patientAge !== null && data.patientAge !== undefined ? `${data.patientAge} Y` : '—',
    data.patientGender || '—',
  ].join(' / ');
  const isPaid = data.paymentBadge === 'PAID';
  const isPending = data.verificationStatus === 'Pending Verification';
  const isRejected = data.verificationStatus === 'Rejected';

  return (
    <article className="flex flex-col justify-between h-full text-slate-900 select-text bg-white">
      <div className="space-y-3">
        {/* Copy & Print Status Strip */}
        <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-200">
          <span className="font-mono text-[8.5pt] font-bold uppercase tracking-[0.12em] text-slate-900 border border-slate-900 px-2 py-0.5 rounded-sm">
            {copyLabel}
          </span>
          <div className="flex items-center gap-1.5">
            {isPending && (
              <span className="font-mono text-[7pt] font-bold uppercase tracking-[0.08em] px-1.5 py-0.5 border border-amber-700 text-amber-800 rounded-sm">
                PENDING
              </span>
            )}
            {isRejected && (
              <span className="font-mono text-[7pt] font-bold uppercase tracking-[0.08em] px-1.5 py-0.5 border border-red-700 text-red-800 rounded-sm">
                REJECTED
              </span>
            )}
            <span
              className={`font-mono text-[7.5pt] font-bold uppercase tracking-[0.1em] px-2 py-0.5 rounded-sm border ${
                data.isReprint
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-400 text-slate-700'
              }`}
              data-testid="receipt-original-reprint-badge"
            >
              {data.isReprint ? 'REPRINT' : 'ORIGINAL'}
            </span>
          </div>
        </div>

        {/* Dynamic Clinic Header */}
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
            <div className="font-display text-[10pt] font-extrabold uppercase tracking-[0.08em] text-slate-900">
              Money Receipt
            </div>
            <div className="text-[6.5pt] uppercase tracking-[0.08em] text-slate-500 mt-1">
              Receipt No.
            </div>
            <div className="font-mono text-[8.5pt] font-bold text-[#DC2626] leading-tight">
              {data.receiptNumber}
            </div>
          </div>
        </header>

        {/* Patient & Payment Meta Grid */}
        <section className="border border-slate-300 rounded-sm overflow-hidden">
          <div className="grid grid-cols-[1.35fr_1fr] divide-x divide-slate-300 text-[7.8pt]">
            <div className="p-2 space-y-1">
              <div className="grid grid-cols-[18mm_1fr] gap-1 items-baseline">
                <span className="text-[6.8pt] font-semibold uppercase tracking-wide text-slate-500">
                  Patient
                </span>
                <span className="font-bold text-[8.8pt] text-slate-900 leading-tight break-words">
                  {data.patientName}
                </span>
              </div>
              <div className="grid grid-cols-[18mm_1fr] gap-1 items-baseline">
                <span className="text-[6.8pt] font-semibold uppercase tracking-wide text-slate-500">
                  Patient ID
                </span>
                <span className="font-mono font-bold text-slate-900">{data.patientCode}</span>
              </div>
              <div className="grid grid-cols-[18mm_1fr] gap-1 items-baseline">
                <span className="text-[6.8pt] font-semibold uppercase tracking-wide text-slate-500">
                  Phone
                </span>
                <span className="font-mono text-slate-800">{data.patientPhone || '—'}</span>
              </div>
              <div className="grid grid-cols-[18mm_1fr] gap-1 items-baseline">
                <span className="text-[6.8pt] font-semibold uppercase tracking-wide text-slate-500">
                  Age / Sex
                </span>
                <span className="text-slate-800">{ageSex}</span>
              </div>
            </div>

            <div className="p-2 space-y-1">
              <div className="grid grid-cols-[14mm_1fr] gap-1 items-baseline">
                <span className="text-[6.8pt] font-semibold uppercase tracking-wide text-slate-500">
                  Date
                </span>
                <span className="font-mono font-semibold text-slate-900">{data.paymentDate}</span>
              </div>
              <div className="grid grid-cols-[14mm_1fr] gap-1 items-baseline">
                <span className="text-[6.8pt] font-semibold uppercase tracking-wide text-slate-500">
                  Time
                </span>
                <span className="font-mono text-slate-800">{data.paymentTime}</span>
              </div>
              <div className="grid grid-cols-[14mm_1fr] gap-1 items-baseline">
                <span className="text-[6.8pt] font-semibold uppercase tracking-wide text-slate-500">
                  Ref. Dr.
                </span>
                <span className="text-slate-800 leading-tight break-words">
                  {data.referringDoctorName || '—'}
                </span>
              </div>
              <div className="pt-1 flex justify-end">
                <span
                  className={`inline-block font-mono text-[8.5pt] font-extrabold uppercase tracking-[0.14em] px-2.5 py-0.5 border-2 rounded-sm ${
                    isPaid
                      ? 'border-emerald-800 text-emerald-900 bg-emerald-50'
                      : 'border-[#DC2626] text-[#991b1b] bg-red-50'
                  }`}
                  data-testid="receipt-payment-status-badge"
                >
                  {data.paymentBadge}
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Physical Cash Collection Summary Table (NO digital/MFS/TrxID fields) */}
        <section className="space-y-2">
          <div className="flex items-center justify-between text-[7pt] font-semibold uppercase tracking-[0.1em] text-slate-600">
            <span>Cash Payment Breakdown</span>
            <span className="font-mono text-slate-800">Mode: Cash Counter</span>
          </div>

          <table className="w-full border-collapse border border-slate-400 text-[8.5pt]">
            <thead>
              <tr className="bg-slate-100 border-b border-slate-400">
                <th className="py-1.5 px-2.5 text-left font-bold uppercase text-[7.2pt] tracking-wider text-slate-700">
                  Description
                </th>
                <th className="py-1.5 px-2.5 text-right font-bold uppercase text-[7.2pt] tracking-wider text-slate-700 w-[38mm]">
                  Amount ({data.currencySymbol || '৳'})
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-300">
              <tr>
                <td className="py-2 px-2.5 text-slate-800 font-medium">Previous Balance</td>
                <td className="py-2 px-2.5 text-right font-mono tabular-nums text-slate-900">
                  {formatAmount(data.previousBalancePaisa, data.currencySymbol)}
                </td>
              </tr>
              <tr className="bg-slate-50">
                <td className="py-2.5 px-2.5 font-extrabold text-slate-950">
                  Cash Paid Today
                </td>
                <td className="py-2.5 px-2.5 text-right font-mono tabular-nums font-extrabold text-[10.5pt] text-[#DC2626]">
                  {formatAmount(data.cashPaidTodayPaisa, data.currencySymbol)}
                </td>
              </tr>
              <tr className="border-t-2 border-slate-900">
                <td className="py-2 px-2.5 font-bold text-slate-900">Remaining Due</td>
                <td className="py-2 px-2.5 text-right font-mono tabular-nums font-extrabold text-[9.5pt] text-slate-950">
                  {formatAmount(data.remainingBalancePaisa, data.currencySymbol)}
                </td>
              </tr>
            </tbody>
          </table>

          {/* Amount in Words */}
          <div className="border border-slate-300 bg-slate-50/70 rounded-sm px-2.5 py-2 text-[7.8pt] leading-[1.35]">
            <span className="font-semibold uppercase tracking-wide text-[6.8pt] text-slate-500 mr-1.5">
              Amount in Words:
            </span>
            <strong className="text-slate-950">{data.amountInWords}</strong>
          </div>

          {!data.isReconciled && (
            <div className="border border-red-700 bg-red-50 px-2 py-1 text-[7pt] font-semibold text-red-900">
              Warning: Stored balance snapshot does not reconcile with payment ledger.
            </div>
          )}
          {isPending && (
            <div className="border border-amber-600 bg-amber-50 px-2 py-1 text-[6.8pt] text-amber-900">
              Note: Pending payment has not yet been settled into the patient&apos;s verified balance.
            </div>
          )}
        </section>
      </div>

      {/* Bottom Signature & Round Clinic Rubber-Stamp Seal Area */}
      <footer className="space-y-2.5 pt-2">
        <div className="grid grid-cols-[1fr_54mm] gap-3 items-end">
          {/* Staff Info on Bottom Left */}
          <div className="space-y-1.5 pb-1 text-[7.5pt]">
            <div>
              <div className="text-[6.5pt] font-semibold uppercase tracking-wider text-slate-500">
                Received By
              </div>
              <div className="font-bold text-slate-900 text-[8.2pt] leading-tight">
                {data.receivedByName}
              </div>
              <div className="font-mono text-[7pt] text-slate-700">
                Staff ID: {data.receivedByStaffId}
              </div>
            </div>
            <div className="pt-2 border-t border-dotted border-slate-300 text-[6.5pt] text-slate-500 font-mono">
              Ref: {data.paymentCode} · Printed Copies: {data.printCount}
            </div>
          </div>

          {/* Generous Blank Area for Manual Signature + Physical Round Rubber Stamp */}
          <div className="flex flex-col items-center">
            <div
              className="w-full h-[30mm] flex flex-col items-center justify-end"
              aria-label="Physical signature and clinic rubber stamp area"
              data-testid="receipt-seal-space"
            >
              {/* Intentionally blank interior for physical round rubber stamp and wet signature */}
            </div>
            <div className="w-full border-t border-slate-900 pt-1 text-center">
              <div className="text-[7pt] font-bold uppercase tracking-[0.06em] text-slate-900">
                {data.receiptSignatureLabel}
              </div>
            </div>
          </div>
        </div>

        <div className="border-t border-slate-200 pt-1.5 text-center text-[6.7pt] leading-[1.3] text-slate-600">
          {data.receiptFooterText}
        </div>
      </footer>
    </article>
  );
}
