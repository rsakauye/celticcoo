// A server-signed time for the event and vendor forms.
// The page asks for a stamp when it renders. The submit handler checks the
// signature and the age. A client clock is not accepted on its own.
// The signing key is the existing TURNSTILE_SECRET. No new secret is created.

export const MIN_FILL_MS = 4_000;
export const MAX_STAMP_AGE_MS = 2 * 60 * 60 * 1000;

function secretOf(env) {
  const secret = env && typeof env.TURNSTILE_SECRET === 'string' ? env.TURNSTILE_SECRET.trim() : '';
  return secret;
}

function bytesToB64url(bytes) {
  let binary = '';
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (const byte of view) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function b64urlToString(value) {
  const text = String(value || '');
  const pad = text.length % 4 === 0 ? '' : '='.repeat(4 - (text.length % 4));
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function sameText(left, right) {
  const a = String(left);
  const b = String(right);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function sign(secret, payload) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return bytesToB64url(sig);
}

export async function issueFormStamp(env, kind, now = Date.now()) {
  const secret = secretOf(env);
  if (!secret || (kind !== 'event' && kind !== 'vendor')) return '';
  const payload = bytesToB64url(new TextEncoder().encode(JSON.stringify({ v: 1, kind, iat: now })));
  return `${payload}.${await sign(secret, payload)}`;
}

export async function checkFormStamp(env, stamp, kind, now = Date.now()) {
  const secret = secretOf(env);
  if (!secret) return { ok: false, reason: 'stamp_not_configured' };
  const parts = String(stamp || '').split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'stamp_missing' };
  const expected = await sign(secret, parts[0]);
  if (!sameText(expected, parts[1])) return { ok: false, reason: 'stamp_invalid' };
  let body;
  try { body = JSON.parse(b64urlToString(parts[0])); } catch { return { ok: false, reason: 'stamp_invalid' }; }
  if (!body || body.v !== 1 || body.kind !== kind || !Number.isFinite(body.iat)) {
    return { ok: false, reason: 'stamp_invalid' };
  }
  const age = now - body.iat;
  if (age < MIN_FILL_MS) return { ok: false, reason: 'too_fast' };
  if (age > MAX_STAMP_AGE_MS) return { ok: false, reason: 'stamp_expired' };
  return { ok: true };
}
