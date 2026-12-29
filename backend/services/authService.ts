import crypto from 'crypto';
import type express from 'express';
import {
  type AuthUser,
  deriveDisplayNameAndInitials,
} from '../../frontend/utils/authEngine.ts';
import {
  financiaStore,
  type PersistenceStore,
  type StoredAccountRecord,
} from './persistenceService.ts';

export type { StoredAccountRecord };

const DEFAULT_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const SCRYPT_V2_COST = { N: 32768, r: 8, p: 2, maxmem: 64 * 1024 * 1024 } as const;
const MAX_IN_MEMORY_REVOKED_TOKENS = 5000;
const MAX_CONCURRENT_SCRYPT = 4;
const MAX_QUEUED_SCRYPT = 16;

export class AuthBusyError extends Error {
  public readonly statusCode = 503;
  constructor() {
    super('Authentication service is busy. Please retry shortly.');
    this.name = 'AuthBusyError';
  }
}

let activeScryptOps = 0;
const scryptWaitQueue: Array<() => void> = [];

async function runWithScryptSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activeScryptOps >= MAX_CONCURRENT_SCRYPT) {
    if (scryptWaitQueue.length >= MAX_QUEUED_SCRYPT) {
      throw new AuthBusyError();
    }
    await new Promise<void>((resolve) => scryptWaitQueue.push(resolve));
  }
  activeScryptOps += 1;
  try {
    return await task();
  } finally {
    activeScryptOps -= 1;
    const next = scryptWaitQueue.shift();
    if (next) next();
  }
}

function scryptAsync(
  password: string,
  salt: string,
  keylen: number,
  options?: crypto.ScryptOptions
): Promise<Buffer> {
  return runWithScryptSlot(
    () =>
      new Promise<Buffer>((resolve, reject) => {
        const cb = (err: Error | null, derivedKey: Buffer) => {
          if (err) reject(err);
          else resolve(derivedKey);
        };
        if (options) crypto.scrypt(password, salt, keylen, options, cb);
        else crypto.scrypt(password, salt, keylen, cb);
      })
  );
}

function resolveSessionSecret(): string {
  const configured = (process.env.AUTH_SESSION_SECRET || '').trim();
  if (process.env.NODE_ENV === 'production') {
    if (configured.length < 32) {
      throw new Error(
        'FATAL: AUTH_SESSION_SECRET must be at least 32 characters in production.'
      );
    }
    return configured;
  }
  if (configured.length >= 16) {
    return configured;
  }
  return crypto.randomBytes(32).toString('hex');
}

const AUTH_SESSION_SECRET = resolveSessionSecret();

export const revokedTokens = new Set<string>();

export function hashPassword(password: string, salt: string): string {
  const derived = crypto.scryptSync(password, salt, 64, SCRYPT_V2_COST).toString('hex');
  return `v2$${SCRYPT_V2_COST.N}$${SCRYPT_V2_COST.r}$${SCRYPT_V2_COST.p}$${derived}`;
}

export function needsPasswordRehash(storedHash: string): boolean {
  return !storedHash.startsWith(`v2$${SCRYPT_V2_COST.N}$${SCRYPT_V2_COST.r}$${SCRYPT_V2_COST.p}$`);
}

export function verifyPassword(
  password: string,
  salt: string,
  expectedHash: string
): boolean {
  if (!password || !salt || !expectedHash) return false;
  try {
    if (expectedHash.startsWith('v2$')) {
      const parts = expectedHash.split('$');
      if (parts.length !== 5) return false;
      const N = Number(parts[1]);
      const r = Number(parts[2]);
      const p = Number(parts[3]);
      const hex = parts[4];
      if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p) || !hex) {
        return false;
      }
      const actual = crypto.scryptSync(password, salt, 64, {
        N,
        r,
        p,
        maxmem: 64 * 1024 * 1024,
      });
      const expected = Buffer.from(hex, 'hex');
      if (actual.length !== expected.length) return false;
      return crypto.timingSafeEqual(actual, expected);
    }

    const actual = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHash, 'hex');
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function runDummyPasswordCheck(password: string): void {
  try {
    crypto.scryptSync(password || 'dummy_password', 'financia_dummy_salt_0001', 64, SCRYPT_V2_COST);
  } catch {
    // ignore
  }
}

export async function hashPasswordAsync(password: string, salt: string): Promise<string> {
  const derived = (await scryptAsync(password, salt, 64, SCRYPT_V2_COST)).toString('hex');
  return `v2$${SCRYPT_V2_COST.N}$${SCRYPT_V2_COST.r}$${SCRYPT_V2_COST.p}$${derived}`;
}

export async function verifyPasswordAsync(
  password: string,
  salt: string,
  expectedHash: string
): Promise<boolean> {
  if (!password || !salt || !expectedHash) return false;
  try {
    if (expectedHash.startsWith('v2$')) {
      const parts = expectedHash.split('$');
      if (parts.length !== 5) return false;
      const N = Number(parts[1]);
      const r = Number(parts[2]);
      const p = Number(parts[3]);
      const hex = parts[4];
      if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p) || !hex) {
        return false;
      }
      const actual = await scryptAsync(password, salt, 64, {
        N,
        r,
        p,
        maxmem: 64 * 1024 * 1024,
      });
      const expected = Buffer.from(hex, 'hex');
      if (actual.length !== expected.length) return false;
      return crypto.timingSafeEqual(actual, expected);
    }

    const actual = await scryptAsync(password, salt, 64);
    const expected = Buffer.from(expectedHash, 'hex');
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch (err) {
    if (err instanceof AuthBusyError) throw err;
    return false;
  }
}

export async function runDummyPasswordCheckAsync(password: string): Promise<void> {
  try {
    await scryptAsync(password || 'dummy_password', 'financia_dummy_salt_0001', 64, SCRYPT_V2_COST);
  } catch (err) {
    if (err instanceof AuthBusyError) throw err;
  }
}

interface SignedTokenPayload {
  user: AuthUser;
  jti: string;
  tv: number;
  iat: number;
  exp: number;
}

export function signAuthToken(
  user: AuthUser,
  options: { tokenVersion?: number; ttlMs?: number } = {}
): string {
  const now = Date.now();
  const ttlMs =
    typeof options.ttlMs === 'number' && Number.isFinite(options.ttlMs) && options.ttlMs > 0
      ? options.ttlMs
      : DEFAULT_SESSION_TTL_MS;
  const payloadObj: SignedTokenPayload = {
    user,
    jti: crypto.randomUUID(),
    tv: Number.isInteger(options.tokenVersion) && (options.tokenVersion ?? 0) >= 1
      ? Number(options.tokenVersion)
      : 1,
    iat: now,
    exp: now + ttlMs,
  };
  const payload = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', AUTH_SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export function decodeAndVerifyAuthToken(
  token: string,
  store?: PersistenceStore
): SignedTokenPayload | null {
  if (!token || revokedTokens.has(token)) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', AUTH_SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const decoded = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8')
    ) as Partial<SignedTokenPayload>;
    if (!decoded.user || typeof decoded.exp !== 'number' || decoded.exp < Date.now()) {
      return null;
    }
    const jti = typeof decoded.jti === 'string' ? decoded.jti : '';
    const tv = typeof decoded.tv === 'number' ? decoded.tv : 1;
    if (store) {
      if (jti && store.isTokenJtiRevoked(jti)) {
        return null;
      }
      const account = store.getAccountById(decoded.user.id);
      if (account) {
        if ((account.tokenVersion ?? 1) !== tv) {
          return null;
        }
        return {
          user: { ...decoded.user, role: account.user.role },
          jti,
          tv,
          iat: typeof decoded.iat === 'number' ? decoded.iat : Date.now(),
          exp: decoded.exp,
        };
      }
    }
    return {
      user: decoded.user,
      jti,
      tv,
      iat: typeof decoded.iat === 'number' ? decoded.iat : Date.now(),
      exp: decoded.exp,
    };
  } catch {
    return null;
  }
}

export function verifyAuthToken(token: string, store?: PersistenceStore): AuthUser | null {
  return decodeAndVerifyAuthToken(token, store)?.user ?? null;
}

export function revokeAuthToken(token: string, store?: PersistenceStore): AuthUser | null {
  if (!token) return null;
  const verified = decodeAndVerifyAuthToken(token, store);
  if (revokedTokens.size >= MAX_IN_MEMORY_REVOKED_TOKENS) {
    const oldest = revokedTokens.values().next().value;
    if (oldest) revokedTokens.delete(oldest);
  }
  revokedTokens.add(token);
  if (verified && store && verified.jti) {
    store.revokeTokenJti(verified.jti, verified.exp);
  }
  return verified?.user ?? null;
}

export function extractBearerOrCookieToken(req: express.Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const rawCookie = req.headers.cookie;
  if (rawCookie) {
    const match = rawCookie
      .split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith('financia_session='));
    if (match) {
      try {
        return decodeURIComponent(match.slice('financia_session='.length));
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function getAuthenticatedUser(
  req: express.Request,
  store?: PersistenceStore
): AuthUser | null {
  const token = extractBearerOrCookieToken(req);
  return token ? verifyAuthToken(token, store) : null;
}

export function ensureDemoInvestorAccount(store: PersistenceStore = financiaStore): void {
  const enabled =
    process.env.NODE_ENV !== 'production' ||
    process.env.FINANCIA_ENABLE_DEMO_USER === 'true';
  if (!enabled) return;

  const email = 'demo@financia.io';
  if (store.hasAccount(email)) return;
  const salt = crypto.randomBytes(16).toString('hex');
  const { displayName, initials } = deriveDisplayNameAndInitials('Demo Investor', email);
  store.setAccount(email, {
    user: {
      id: 'usr_demo_financia',
      name: displayName,
      email,
      provider: 'email',
      initials,
      createdAt: new Date().toISOString(),
      role: 'investor',
    },
    salt,
    passwordHash: hashPassword('DemoPass2026!', salt),
    tokenVersion: 1,
  });
}
