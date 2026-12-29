import type express from 'express';
import { Router } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  type AuthProvider,
  type AuthUser,
  deriveDisplayNameAndInitials,
  normalizeEmail,
  validateAuthCredentials,
} from '../../frontend/utils/authEngine.ts';
import {
  AuthBusyError,
  ensureDemoInvestorAccount,
  extractBearerOrCookieToken,
  getAuthenticatedUser,
  hashPasswordAsync,
  needsPasswordRehash,
  revokeAuthToken,
  runDummyPasswordCheckAsync,
  signAuthToken,
  verifyAuthToken,
  verifyPasswordAsync,
} from '../services/authService.ts';
import { financiaStore, type PersistenceStore, type StoredAccountRecord } from '../services/persistenceService.ts';
import { securityAuditLog } from '../services/auditLogService.ts';
import { extractClientIp } from '../middleware/securityMiddleware.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FIREBASE_CONFIG_PATH = path.resolve(__dirname, '..', '..', 'firebase-applet-config.json');

const MAX_FAILED_LOGIN_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000;
const SESSION_MAX_AGE_SEC = 24 * 60 * 60;

interface CachedJwks {
  keysByKid: Map<string, crypto.JsonWebKey>;
  expiresAtMs: number;
}
let cachedFirebaseJwks: CachedJwks | null = null;

function resolveFirebaseProjectId(): string | null {
  try {
    if (!fs.existsSync(FIREBASE_CONFIG_PATH)) return null;
    const raw = JSON.parse(fs.readFileSync(FIREBASE_CONFIG_PATH, 'utf8')) as { projectId?: string };
    return typeof raw.projectId === 'string' && raw.projectId.trim() ? raw.projectId.trim() : null;
  } catch {
    return null;
  }
}

async function fetchFirebaseSecureTokenJwks(): Promise<Map<string, crypto.JsonWebKey>> {
  if (cachedFirebaseJwks && cachedFirebaseJwks.expiresAtMs > Date.now()) {
    return cachedFirebaseJwks.keysByKid;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(
      'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com',
      { signal: controller.signal }
    );
    if (!res.ok) throw new Error(`JWK fetch failed (${res.status})`);
    const body = (await res.json()) as { keys?: Array<crypto.JsonWebKey & { kid?: string }> };
    const map = new Map<string, crypto.JsonWebKey>();
    for (const k of body.keys || []) {
      if (k && typeof k.kid === 'string') {
        map.set(k.kid, k);
      }
    }
    if (map.size === 0) throw new Error('Empty JWK set');
    cachedFirebaseJwks = { keysByKid: map, expiresAtMs: Date.now() + 60 * 60 * 1000 };
    return map;
  } finally {
    clearTimeout(timer);
  }
}

async function verifyFirebaseIdToken(
  idToken: string
): Promise<{ email: string; name?: string; provider: AuthProvider } | null> {
  const projectId = resolveFirebaseProjectId();
  if (!projectId) return null;
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;

  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      aud?: string;
      iss?: string;
      sub?: string;
      exp?: number;
      iat?: number;
      email?: string;
      email_verified?: boolean;
      name?: string;
      firebase?: { sign_in_provider?: string };
    };

    if (header.alg !== 'RS256' || !header.kid) return null;
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      payload.aud !== projectId ||
      payload.iss !== `https://securetoken.google.com/${projectId}` ||
      typeof payload.sub !== 'string' ||
      !payload.sub.trim() ||
      typeof payload.exp !== 'number' ||
      payload.exp <= nowSec ||
      typeof payload.iat !== 'number' ||
      payload.iat > nowSec + 300 ||
      payload.email_verified !== true ||
      typeof payload.email !== 'string' ||
      !payload.email.trim()
    ) {
      return null;
    }

    const keys = await fetchFirebaseSecureTokenJwks();
    const jwk = keys.get(header.kid);
    if (!jwk) return null;

    const pubKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${parts[0]}.${parts[1]}`);
    verifier.end();
    const validSig = verifier.verify(pubKey, Buffer.from(parts[2], 'base64url'));
    if (!validSig) return null;

    const signInProvider = payload.firebase?.sign_in_provider || '';
    const mappedProvider: AuthProvider = signInProvider.includes('apple')
      ? 'apple'
      : signInProvider.includes('github')
        ? 'github'
        : 'google';

    return {
      email: normalizeEmail(payload.email),
      name: typeof payload.name === 'string' ? payload.name.trim() : undefined,
      provider: mappedProvider,
    };
  } catch {
    return null;
  }
}

function getAllowedAdminEmails(): Set<string> {
  return new Set(
    String(process.env.FINANCIA_ADMIN_EMAILS || '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
  );
}

function syncAccountRole(
  email: string,
  record: StoredAccountRecord,
  store: PersistenceStore
): AuthUser {
  const normalizedEmail = normalizeEmail(email);
  const expectedRole: AuthUser['role'] = getAllowedAdminEmails().has(normalizedEmail)
    ? 'admin'
    : 'investor';
  if (record.user.role === expectedRole) return record.user;
  const updatedUser: AuthUser = { ...record.user, role: expectedRole };
  store.setAccount(normalizedEmail, { ...record, user: updatedUser });
  return updatedUser;
}

function buildCookieAttributes(req: express.Request, maxAgeSec: number, value: string): string {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const attrs = [
    `financia_session=${encodeURIComponent(value)}`,
    'Path=/',
    `Max-Age=${maxAgeSec}`,
    'HttpOnly',
    isHttps ? 'SameSite=None' : 'SameSite=Lax',
    ...(isHttps ? ['Secure', 'Partitioned'] : []),
  ];
  return attrs.join('; ');
}

function setSessionCookie(req: express.Request, res: express.Response, token: string): void {
  res.setHeader('Set-Cookie', buildCookieAttributes(req, SESSION_MAX_AGE_SEC, token));
}

function clearSessionCookie(req: express.Request, res: express.Response): void {
  res.setHeader('Set-Cookie', buildCookieAttributes(req, 0, ''));
}

export function createAuthRouter(store: PersistenceStore = financiaStore): Router {
  const router = Router();
  ensureDemoInvestorAccount(store);

  const handleAuthBusy = (res: express.Response, err: unknown): boolean => {
    if (err instanceof AuthBusyError) {
      res.setHeader('Retry-After', '2');
      res.status(503).json({ error: err.message });
      return true;
    }
    return false;
  };

  router.post('/register', async (req, res, next) => {
    try {
      const body = (req.body || {}) as {
        email?: string;
        password?: string;
        name?: string;
      };
      const email = normalizeEmail(String(body.email || ''));
      const password = String(body.password || '');
      const preferredName = typeof body.name === 'string' ? body.name.trim() : '';

      const validation = validateAuthCredentials({
        mode: 'signup',
        email,
        password,
        name: preferredName,
      });
      if (!validation.valid) {
        const firstError =
          validation.fieldErrors.email ||
          validation.fieldErrors.password ||
          validation.fieldErrors.name ||
          'Invalid account details.';
        res.status(400).json({ error: firstError, fieldErrors: validation.fieldErrors });
        return;
      }

      if (store.hasAccount(email)) {
        res.status(409).json({
          error: 'An account with this email already exists. Please log in instead.',
        });
        return;
      }

      const salt = crypto.randomBytes(16).toString('hex');
      const { displayName, initials } = deriveDisplayNameAndInitials(preferredName, email);
      const role: AuthUser['role'] = getAllowedAdminEmails().has(email) ? 'admin' : 'investor';
      const user: AuthUser = {
        id: `usr_${crypto.randomUUID().slice(0, 12)}`,
        name: displayName,
        email,
        provider: 'email',
        initials,
        createdAt: new Date().toISOString(),
        role,
      };

      const passwordHash = await hashPasswordAsync(password, salt);
      if (store.hasAccount(email)) {
        res.status(409).json({
          error: 'An account with this email already exists. Please log in instead.',
        });
        return;
      }

      store.setAccount(email, {
        user,
        salt,
        passwordHash,
        tokenVersion: 1,
      });

      const token = signAuthToken(user, { tokenVersion: 1 });
      setSessionCookie(req, res, token);
      securityAuditLog.record({
        event: 'auth.register',
        userId: user.id,
        rawIp: extractClientIp(req),
        detail: 'New investor workspace account registered via email',
      });
      res.status(201).json({ user, token });
    } catch (err) {
      if (!handleAuthBusy(res, err)) next(err);
    }
  });

  router.post('/login', async (req, res, next) => {
    try {
      const body = (req.body || {}) as { email?: string; password?: string };
      const email = normalizeEmail(String(body.email || ''));
      const password = String(body.password || '');

      const validation = validateAuthCredentials({
        mode: 'login',
        email,
        password,
      });
      if (!validation.valid) {
        const firstError =
          validation.fieldErrors.email ||
          validation.fieldErrors.password ||
          'Please enter your email and password.';
        res.status(400).json({ error: firstError, fieldErrors: validation.fieldErrors });
        return;
      }

      const nowMs = Date.now();
      const record = store.getAccount(email);
      if (!record) {
        await runDummyPasswordCheckAsync(password);
        securityAuditLog.record({
          event: 'auth.login.failed',
          userId: null,
          rawIp: extractClientIp(req),
          detail: 'Rejected sign-in attempt due to invalid credentials',
          severity: 'warning',
        });
        res.status(401).json({
          error: 'Invalid email or password.',
        });
        return;
      }

      if (record.lockedUntilMs && record.lockedUntilMs > nowMs) {
        const retryAfterSec = Math.max(1, Math.ceil((record.lockedUntilMs - nowMs) / 1000));
        res.setHeader('Retry-After', String(retryAfterSec));
        securityAuditLog.record({
          event: 'auth.lockout',
          userId: record.user.id,
          rawIp: extractClientIp(req),
          detail: 'Blocked login attempt during active brute-force account cooldown',
          severity: 'warning',
        });
        res.status(429).json({
          error: 'Account temporarily locked due to repeated failed sign-in attempts. Try again later.',
          retryAfterSeconds: retryAfterSec,
        });
        return;
      }

      if (!(await verifyPasswordAsync(password, record.salt, record.passwordHash))) {
        const lockStatus = store.recordFailedLoginAttempt(
          email,
          MAX_FAILED_LOGIN_ATTEMPTS,
          LOCKOUT_DURATION_MS,
          nowMs
        );
        securityAuditLog.record({
          event: lockStatus.lockedNow ? 'auth.lockout' : 'auth.login.failed',
          userId: record.user.id,
          rawIp: extractClientIp(req),
          detail: lockStatus.lockedNow
            ? 'Account locked after 5 consecutive invalid sign-in attempts'
            : 'Rejected sign-in attempt due to invalid credentials',
          severity: 'warning',
        });
        if (lockStatus.lockedNow) {
          const retryAfterSec = Math.ceil(LOCKOUT_DURATION_MS / 1000);
          res.setHeader('Retry-After', String(retryAfterSec));
          res.status(429).json({
            error: 'Account temporarily locked after repeated invalid password attempts.',
            retryAfterSeconds: retryAfterSec,
          });
          return;
        }
        res.status(401).json({
          error: 'Invalid email or password.',
        });
        return;
      }

      store.resetFailedLoginAttempts(email);

      // Transparently upgrade legacy N=16384 scrypt hashes to v2 parameters upon verified sign-in
      if (needsPasswordRehash(record.passwordHash)) {
        const nextSalt = crypto.randomBytes(16).toString('hex');
        const upgradedHash = await hashPasswordAsync(password, nextSalt);
        store.setAccount(email, {
          ...record,
          salt: nextSalt,
          passwordHash: upgradedHash,
        });
      }

      const freshRecord = store.getAccount(email) ?? record;
      const syncedUser = syncAccountRole(email, freshRecord, store);
      const tokenVersion = freshRecord.tokenVersion ?? 1;
      const token = signAuthToken(syncedUser, { tokenVersion });
      setSessionCookie(req, res, token);
      securityAuditLog.record({
        event: 'auth.login.success',
        userId: syncedUser.id,
        rawIp: extractClientIp(req),
        detail: 'Signed in via password verification (scrypt)',
      });
      res.json({ user: syncedUser, token });
    } catch (err) {
      if (!handleAuthBusy(res, err)) next(err);
    }
  });

  // Fail-closed federated OAuth endpoint: requires a cryptographically verified Firebase ID token.
  router.post('/oauth', async (req, res) => {
    const body = (req.body || {}) as {
      idToken?: unknown;
      provider?: unknown;
    };
    const rawIdToken = typeof body.idToken === 'string' ? body.idToken.trim() : '';

    if (!rawIdToken) {
      securityAuditLog.record({
        event: 'auth.oauth.rejected',
        userId: null,
        rawIp: extractClientIp(req),
        detail: 'Rejected unverified OAuth payload missing cryptographic ID token',
        severity: 'warning',
      });
      res.status(403).json({
        error:
          'Federated sign-in requires a verified Google/Firebase ID token. Please use Email & Password or verified Google Sign-In.',
        code: 'OAUTH_TOKEN_REQUIRED',
      });
      return;
    }

    const verifiedIdentity = await verifyFirebaseIdToken(rawIdToken);
    if (!verifiedIdentity) {
      securityAuditLog.record({
        event: 'auth.oauth.rejected',
        userId: null,
        rawIp: extractClientIp(req),
        detail: 'Rejected invalid or unverified OAuth ID token',
        severity: 'warning',
      });
      res.status(401).json({
        error: 'Unable to verify federated identity token.',
        code: 'OAUTH_TOKEN_INVALID',
      });
      return;
    }

    const existing = store.getAccount(verifiedIdentity.email);
    let user: AuthUser;
    let tokenVersion = 1;

    if (existing) {
      user = syncAccountRole(verifiedIdentity.email, existing, store);
      tokenVersion = existing.tokenVersion ?? 1;
    } else {
      const { displayName, initials } = deriveDisplayNameAndInitials(
        verifiedIdentity.name,
        verifiedIdentity.email
      );
      const role: AuthUser['role'] = getAllowedAdminEmails().has(verifiedIdentity.email)
        ? 'admin'
        : 'investor';
      user = {
        id: `usr_${verifiedIdentity.provider}_${crypto.randomUUID().slice(0, 8)}`,
        name: displayName,
        email: verifiedIdentity.email,
        provider: verifiedIdentity.provider,
        initials,
        createdAt: new Date().toISOString(),
        role,
      };
      store.setAccount(verifiedIdentity.email, {
        user,
        salt: crypto.randomBytes(16).toString('hex'),
        passwordHash: '',
        tokenVersion: 1,
      });
    }

    const token = signAuthToken(user, { tokenVersion });
    setSessionCookie(req, res, token);
    securityAuditLog.record({
      event: 'auth.login.success',
      userId: user.id,
      rawIp: extractClientIp(req),
      detail: `Signed in via verified ${verifiedIdentity.provider} ID token`,
    });
    res.json({ user, token });
  });

  router.get('/me', (req, res) => {
    const token = extractBearerOrCookieToken(req);
    const user = token ? verifyAuthToken(token, store) : null;
    if (!user) {
      res.json({ authenticated: false, user: null });
      return;
    }
    const existing = store.getAccount(user.email) ?? store.getAccountById(user.id);
    const refreshedUser: AuthUser = existing
      ? syncAccountRole(existing.user.email, existing, store)
      : {
          ...user,
          role: getAllowedAdminEmails().has(normalizeEmail(user.email)) ? 'admin' : 'investor',
        };
    res.json({ authenticated: true, user: refreshedUser });
  });

  router.post('/change-password', async (req, res, next) => {
    try {
      const token = extractBearerOrCookieToken(req);
      const user = token ? verifyAuthToken(token, store) : null;
      if (!user) {
        res.status(401).json({ error: 'Authentication required to change password.' });
        return;
      }

      const body = (req.body || {}) as {
        currentPassword?: unknown;
        newPassword?: unknown;
      };
      const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
      const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

      const account = store.getAccountById(user.id);
      if (!account) {
        res.status(404).json({ error: 'Account record not found.' });
        return;
      }
      if (!account.passwordHash || !(await verifyPasswordAsync(currentPassword, account.salt, account.passwordHash))) {
        securityAuditLog.record({
          event: 'auth.login.failed',
          userId: user.id,
          rawIp: extractClientIp(req),
          detail: 'Rejected password change due to incorrect current password',
          severity: 'warning',
        });
        res.status(401).json({ error: 'Current password is incorrect.' });
        return;
      }

      const validation = validateAuthCredentials({
        mode: 'signup',
        email: account.user.email,
        password: newPassword,
        name: account.user.name,
      });
      if (!validation.valid) {
        res.status(400).json({
          error: validation.fieldErrors.password || 'New password does not meet security policy.',
          fieldErrors: validation.fieldErrors,
        });
        return;
      }
      if (currentPassword === newPassword) {
        res.status(400).json({ error: 'New password must differ from your current password.' });
        return;
      }

      const nextSalt = crypto.randomBytes(16).toString('hex');
      const nextHash = await hashPasswordAsync(newPassword, nextSalt);
      const nextTokenVersion = store.updateUserPassword(user.id, nextSalt, nextHash);
      if (token) {
        revokeAuthToken(token, store);
      }

      const nextToken = signAuthToken(account.user, { tokenVersion: nextTokenVersion });
      setSessionCookie(req, res, nextToken);
      securityAuditLog.record({
        event: 'auth.password_changed',
        userId: user.id,
        rawIp: extractClientIp(req),
        detail: 'Password rotated and all prior workspace sessions invalidated',
      });
      res.json({ ok: true, user: account.user, token: nextToken });
    } catch (err) {
      if (!handleAuthBusy(res, err)) next(err);
    }
  });

  router.post('/logout', (req, res) => {
    const token = extractBearerOrCookieToken(req);
    const user = token ? revokeAuthToken(token, store) : null;
    if (user) {
      securityAuditLog.record({
        event: 'auth.logout',
        userId: user.id,
        rawIp: extractClientIp(req),
        detail: 'Session revoked and signed out cleanly',
      });
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  router.post('/logout-all', (req, res) => {
    const user = getAuthenticatedUser(req, store);
    if (!user) {
      res.status(401).json({ error: 'Authentication required to revoke all sessions.' });
      return;
    }
    const token = extractBearerOrCookieToken(req);
    if (token) {
      revokeAuthToken(token, store);
    }
    const nextVersion = store.incrementTokenVersion(user.id);
    securityAuditLog.record({
      event: 'auth.logout_all',
      userId: user.id,
      rawIp: extractClientIp(req),
      detail: `All active sessions invalidated globally (tokenVersion=${nextVersion})`,
    });
    clearSessionCookie(req, res);
    res.json({ ok: true, tokenVersion: nextVersion });
  });

  router.delete('/account', async (req, res, next) => {
    try {
      const token = extractBearerOrCookieToken(req);
      const user = token ? verifyAuthToken(token, store) : null;
      if (!user) {
        res.status(401).json({ error: 'Authentication required to delete account.' });
        return;
      }

      const account = store.getAccountById(user.id);
      if (!account) {
        res.status(404).json({ error: 'Account record not found.' });
        return;
      }

      const body = (req.body || {}) as { currentPassword?: unknown; confirm?: unknown };
      if (account.passwordHash) {
        const currentPassword =
          typeof body.currentPassword === 'string' ? body.currentPassword : '';
        if (!currentPassword) {
          res.status(400).json({ error: 'Current password is required to delete your account.' });
          return;
        }
        if (!(await verifyPasswordAsync(currentPassword, account.salt, account.passwordHash))) {
          res.status(401).json({ error: 'Current password is incorrect.' });
          return;
        }
      } else if (body.confirm !== true) {
        res.status(400).json({ error: 'Explicit confirmation is required to delete your account.' });
        return;
      }

      if (token) {
        revokeAuthToken(token, store);
      }
      store.incrementTokenVersion(user.id);
      const deleted = store.deleteUserAccount(user.id);
      if (!deleted) {
        res.status(404).json({ error: 'Account record not found.' });
        return;
      }

      securityAuditLog.record({
        event: 'auth.account_deleted',
        userId: null,
        rawIp: extractClientIp(req),
        detail: 'Account and user-scoped workspace records permanently erased (DPDP request)',
      });
      clearSessionCookie(req, res);
      res.json({ ok: true, deleted: true });
    } catch (err) {
      if (!handleAuthBusy(res, err)) next(err);
    }
  });

  return router;
}
