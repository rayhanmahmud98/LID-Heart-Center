const DHAKA_TIMEZONE = 'Asia/Dhaka';

export function getDhakaDateIso(offsetDays = 0): string {
  const now = new Date();
  const target = new Date(now.getTime() + offsetDays * 86_400_000);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: DHAKA_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(target);

  const year = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

export function getDhakaDatetimeLocalIso(): string {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: DHAKA_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);

  const year = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  const hour = parts.find((p) => p.type === 'hour')?.value ?? '09';
  const minute = parts.find((p) => p.type === 'minute')?.value ?? '00';
  return `${year}-${month}-${day}T${hour}:${minute}`;
}

export function getDhakaYear(): number {
  return Number(getDhakaDateIso(0).slice(0, 4));
}

export function isValidIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function parseIsoDateParts(dateIso: string): { year: number; month: number; day: number } {
  if (!isValidIsoDate(dateIso)) {
    throw new Error(`Invalid date "${dateIso}". Expected valid YYYY-MM-DD.`);
  }
  const [year, month, day] = dateIso.trim().split('-').map(Number);
  return { year, month, day };
}

export function addCalendarDaysIso(dateIso: string, days: number): string {
  const { year, month, day } = parseIsoDateParts(dateIso);
  const dt = new Date(Date.UTC(year, month - 1, day + Math.trunc(days)));
  return dt.toISOString().slice(0, 10);
}

export function diffCalendarDaysIso(fromIso: string, toIso: string): number {
  const from = parseIsoDateParts(fromIso);
  const to = parseIsoDateParts(toIso);
  const fromMs = Date.UTC(from.year, from.month - 1, from.day);
  const toMs = Date.UTC(to.year, to.month - 1, to.day);
  return Math.round((toMs - fromMs) / 86_400_000);
}

/**
 * Adds exact calendar months in Asia/Dhaka date space with end-of-month clamping
 * (e.g. Jan 1 -> Feb 1, Feb 1 -> Mar 1, Jan 31 -> Feb 28 or Feb 29 in leap years).
 */
export function addCalendarMonthsIso(dateIso: string, months: number): string {
  const { year, month, day } = parseIsoDateParts(dateIso);
  const zeroBasedMonth = month - 1 + Math.trunc(months);
  const targetYear = year + Math.floor(zeroBasedMonth / 12);
  const targetMonthIndex = ((zeroBasedMonth % 12) + 12) % 12;
  const maxDayInTargetMonth = new Date(Date.UTC(targetYear, targetMonthIndex + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, maxDayInTargetMonth);
  const dt = new Date(Date.UTC(targetYear, targetMonthIndex, clampedDay));
  return dt.toISOString().slice(0, 10);
}

export function nextSequenceFromCodes(codes: string[], startNumber = 1): number {
  let maxNum = startNumber - 1;
  for (const code of codes) {
    const match = /(\d+)$/.exec(code.trim());
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > maxNum) {
        maxNum = n;
      }
    }
  }
  return maxNum + 1;
}
