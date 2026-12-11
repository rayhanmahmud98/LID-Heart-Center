import crypto from 'node:crypto';

const SCRYPT_KEYLEN = 64;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, salt, hexHash] = parts;
  const expected = Buffer.from(hexHash, 'hex');
  const actual = crypto.scryptSync(password, salt, expected.length);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function hashSessionToken(token: string): string {
  const secret = getSessionSecret();
  return crypto.createHmac('sha256', secret).update(token).digest('hex');
}

let cachedEphemeralSecret: string | null = null;
let warnedMissingSecret = false;
export function getSessionSecret(): string {
  if (process.env['SESSION_SECRET'] && process.env['SESSION_SECRET'].length >= 16) {
    return process.env['SESSION_SECRET'];
  }
  if (!warnedMissingSecret && process.env['NODE_ENV'] === 'production') {
    warnedMissingSecret = true;
    console.warn(
      'SECURITY WARNING: SESSION_SECRET is missing or shorter than 16 chars in production; using an ephemeral process secret.',
    );
  }
  if (!cachedEphemeralSecret) {
    cachedEphemeralSecret = crypto.randomBytes(32).toString('hex');
  }
  return cachedEphemeralSecret;
}

export function maskAccountNumber(rawAccount: string): { masked: string; last4: string } {
  const cleaned = rawAccount.replace(/\s+/g, '');
  if (cleaned.length <= 4) {
    return { masked: `****${cleaned}`, last4: cleaned };
  }
  const last4 = cleaned.slice(-4);
  const prefix = cleaned.length >= 8 ? cleaned.slice(0, 3) : '';
  const maskedBody = '*'.repeat(Math.max(4, cleaned.length - prefix.length - 4));
  return { masked: `${prefix}${maskedBody}${last4}`, last4 };
}

export function computeSha256(payload: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}
