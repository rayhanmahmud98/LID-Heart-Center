// Session credentials are stored strictly in server-issued HttpOnly cookies (never JS memory/localStorage/sessionStorage).
let memoryCsrfToken: string | null = null;

function readCookie(name: string): string | null {
  if (typeof document === 'undefined' || !document.cookie) return null;
  for (const part of document.cookie.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return part.slice(eq + 1).trim();
      }
    }
  }
  return null;
}

export function setCsrfToken(token: string | null): void {
  memoryCsrfToken = token;
}

export function getCsrfToken(): string | null {
  return memoryCsrfToken || readCookie('lid_csrf');
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

let permissionVersionListener: ((version: number) => void) | null = null;
let forbiddenListener: (() => void) | null = null;

export function registerPermissionSyncHandlers(handlers: {
  onPermissionVersion?: (version: number) => void;
  onForbidden?: () => void;
}): void {
  permissionVersionListener = handlers.onPermissionVersion ?? null;
  forbiddenListener = handlers.onForbidden ?? null;
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const method = (init.method ?? 'GET').toUpperCase();
  headers.set('X-Requested-With', 'XMLHttpRequest');

  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    const csrf = getCsrfToken();
    if (csrf) {
      headers.set('X-CSRF-Token', csrf);
    }
  }
  if (init.body && typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, { ...init, headers, credentials: 'include' });
  const versionHeader = res.headers.get('X-Permission-Version');
  if (versionHeader && permissionVersionListener && !path.startsWith('/api/auth/')) {
    const parsedVersion = Number(versionHeader);
    if (Number.isFinite(parsedVersion) && parsedVersion > 0) {
      permissionVersionListener(parsedVersion);
    }
  }

  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }

  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth/')) {
      memoryCsrfToken = null;
    }
    if (res.status === 403 && forbiddenListener && !path.startsWith('/api/auth/')) {
      forbiddenListener();
    }
    const errMsg =
      parsed && typeof parsed === 'object' && 'error' in parsed
        ? String((parsed as { error: unknown }).error)
        : `Request failed with status ${res.status}`;
    throw new ApiError(errMsg, res.status);
  }

  return parsed as T;
}

function escapeCsvCell(val: unknown): string {
  let str = val === null || val === undefined ? '' : String(val);
  // Neutralize spreadsheet formula injection
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function downloadCsv(
  filename: string,
  headers: string[],
  rows: Array<Array<unknown>>,
): void {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((r) => r.map(escapeCsvCell).join(',')),
  ];
  const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
