/**
 * Safe integer minor-unit (paisa) arithmetic for BDT (৳).
 * 1 BDT = 100 paisa. Never uses floating-point arithmetic for monetary totals.
 */

export function bdtToPaisa(bdtInput: number | string): number {
  const raw = typeof bdtInput === 'number' ? bdtInput.toFixed(2) : String(bdtInput).trim();
  if (!/^-?\d+(\.\d{1,2})?$/.test(raw)) {
    throw new Error(`Invalid BDT monetary value: "${bdtInput}"`);
  }
  const negative = raw.startsWith('-');
  const unsigned = negative ? raw.slice(1) : raw;
  const [wholePart, fracPart = ''] = unsigned.split('.');
  const paddedFrac = (fracPart + '00').slice(0, 2);
  const paisa = parseInt(wholePart, 10) * 100 + parseInt(paddedFrac, 10);
  if (!Number.isSafeInteger(paisa)) {
    throw new Error('Monetary value exceeds safe integer range');
  }
  return negative ? -paisa : paisa;
}

export function paisaToBdtNumber(paisa: number): number {
  return Math.trunc(paisa) / 100;
}

export function formatBdt(paisa: number, options?: { showDecimals?: boolean }): string {
  const safe = Math.trunc(paisa);
  const negative = safe < 0;
  const abs = Math.abs(safe);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;

  const formattedWhole = formatSouthAsianGrouping(whole);
  const showDecimals = options?.showDecimals ?? frac !== 0;
  const decimalSuffix = showDecimals ? `.${String(frac).padStart(2, '0')}` : '';
  return `${negative ? '-' : ''}৳${formattedWhole}${decimalSuffix}`;
}

function formatSouthAsianGrouping(n: number): string {
  const s = String(n);
  if (s.length <= 3) return s;
  const lastThree = s.slice(-3);
  const rest = s.slice(0, -3);
  const groupedRest = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${groupedRest},${lastThree}`;
}

export function calculateNetPackagePaisa(packageFeePaisa: number, discountPaisa: number): number {
  if (!Number.isSafeInteger(packageFeePaisa) || !Number.isSafeInteger(discountPaisa)) {
    throw new Error('Package fee and discount must be integer paisa amounts');
  }
  if (packageFeePaisa < 0 || discountPaisa < 0) {
    throw new Error('Package fee and discount cannot be negative');
  }
  if (discountPaisa > packageFeePaisa) {
    throw new Error('Discount cannot exceed package fee');
  }
  return packageFeePaisa - discountPaisa;
}

/**
 * Remaining Balance = Net Package Amount - Verified Payments + Verified Refunds
 */
export function calculateRemainingBalancePaisa(params: {
  netPackagePaisa: number;
  verifiedPaymentsPaisa: number;
  verifiedRefundsPaisa: number;
}): number {
  const { netPackagePaisa, verifiedPaymentsPaisa, verifiedRefundsPaisa } = params;
  return Math.trunc(netPackagePaisa) - Math.trunc(verifiedPaymentsPaisa) + Math.trunc(verifiedRefundsPaisa);
}

/**
 * Net Operating Cash Result = Verified Collections - Verified Refunds - Approved Expenses
 */
export function calculateNetOperatingCashPaisa(params: {
  verifiedCollectionsPaisa: number;
  verifiedRefundsPaisa: number;
  approvedExpensesPaisa: number;
}): number {
  const { verifiedCollectionsPaisa, verifiedRefundsPaisa, approvedExpensesPaisa } = params;
  return (
    Math.trunc(verifiedCollectionsPaisa) -
    Math.trunc(verifiedRefundsPaisa) -
    Math.trunc(approvedExpensesPaisa)
  );
}

const ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];

const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function twoDigitsToWords(num: number): string {
  if (num === 0) return '';
  if (num < 20) return ONES[num];
  const ten = Math.floor(num / 10);
  const one = num % 10;
  return one ? `${TENS[ten]} ${ONES[one]}` : TENS[ten];
}

function integerToWords(n: number): string {
  if (n === 0) return 'Zero';
  const parts: string[] = [];
  const crore = Math.floor(n / 10000000);
  const lakh = Math.floor((n % 10000000) / 100000);
  const thousand = Math.floor((n % 100000) / 1000);
  const hundred = Math.floor((n % 1000) / 100);
  const remainder = n % 100;

  if (crore > 0) parts.push(`${integerToWords(crore)} Crore`);
  if (lakh > 0) parts.push(`${twoDigitsToWords(lakh)} Lakh`);
  if (thousand > 0) parts.push(`${twoDigitsToWords(thousand)} Thousand`);
  if (hundred > 0) parts.push(`${ONES[hundred]} Hundred`);
  if (remainder > 0) parts.push(twoDigitsToWords(remainder));
  return parts.join(' ').trim();
}

export function numberToWordsBDT(paisa: number): string {
  const safe = Math.abs(Math.trunc(paisa));
  const taka = Math.floor(safe / 100);
  const remPaisa = safe % 100;
  const takaWords = `${integerToWords(taka)} Taka`;
  if (remPaisa > 0) {
    return `${takaWords} and ${integerToWords(remPaisa)} Paisa Only`;
  }
  return `${takaWords} Only`;
}
