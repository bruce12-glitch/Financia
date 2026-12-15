import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearAuthSession,
  deriveDisplayNameAndInitials,
  evaluatePasswordStrength,
  isValidEmail,
  normalizeEmail,
  persistAuthSession,
  validateAuthCredentials,
} from './authEngine.ts';

test('normalizeEmail and isValidEmail validate cleanly', () => {
  assert.equal(normalizeEmail('  Trader@Financia.IO  '), 'trader@financia.io');
  assert.equal(isValidEmail('analyst@domain.com'), true);
  assert.equal(isValidEmail('not-an-email'), false);
  assert.equal(isValidEmail('user@localhost'), false);
});

test('deriveDisplayNameAndInitials builds clean name and initials from full name or email', () => {
  assert.deepEqual(deriveDisplayNameAndInitials('alex mercer', 'a@b.com'), {
    displayName: 'Alex Mercer',
    initials: 'AM',
  });
  assert.deepEqual(deriveDisplayNameAndInitials('', 'maya.lin@financia.io'), {
    displayName: 'Maya Lin',
    initials: 'ML',
  });
  assert.deepEqual(deriveDisplayNameAndInitials('', 'quant@financia.io'), {
    displayName: 'Quant',
    initials: 'QU',
  });
});

test('evaluatePasswordStrength scores short, weak, fair, and strong passwords', () => {
  assert.equal(evaluatePasswordStrength('').score, 0);
  assert.equal(evaluatePasswordStrength('abc123').label, 'Too short');
  assert.equal(evaluatePasswordStrength('password12').label, 'Weak');
  assert.equal(evaluatePasswordStrength('Password12').label, 'Fair');
  assert.equal(evaluatePasswordStrength('Financia#2026!').label, 'Strong');
});

test('validateAuthCredentials enforces email format and minimum password length', () => {
  const invalid = validateAuthCredentials({
    mode: 'signup',
    email: 'bad-email',
    password: 'short',
  });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.fieldErrors.email);
  assert.ok(invalid.fieldErrors.password);

  const valid = validateAuthCredentials({
    mode: 'login',
    email: 'demo@financia.io',
    password: 'DemoPass2026!',
  });
  assert.equal(valid.valid, true);
  assert.deepEqual(valid.fieldErrors, {});
});

test('persistAuthSession and clearAuthSession dispatch financia-auth-change in browser environments', () => {
  const originalWindow = globalThis.window;
  const dispatched: string[] = [];
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
      dispatchEvent: (ev: Event) => {
        dispatched.push(ev.type);
        return true;
      },
    },
  });

  try {
    persistAuthSession({
      token: 'tok_123',
      user: {
        id: 'u1',
        name: 'Demo User',
        email: 'demo@financia.io',
        provider: 'email',
        initials: 'DU',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    });
    clearAuthSession();
    assert.deepEqual(dispatched, ['financia-auth-change', 'financia-auth-change']);
  } finally {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: originalWindow,
      });
    }
  }
});
