/**
 * Verify the signed action links the local watcher puts in the email.
 * Mirrors src/decisions.js: HMAC-SHA256 with a key derived from ADMIN_SECRET.
 */
const encoder = new TextEncoder();

function b64urlToBytes(value) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function bytesToB64url(bytes) {
  let binary = '';
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function hmac(keyBytes, message) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', key, encoder.encode(message));
}

export async function verifyActionToken(secret, token) {
  if (!secret) return null;
  const [body, mac] = String(token ?? '').split('.');
  if (!body || !mac || body.length > 600) return null;
  const linkKey = await hmac(encoder.encode(secret), 'decision-links-v1');
  const expected = bytesToB64url(await hmac(linkKey, body));
  if (expected.length !== mac.length) return null;
  let diff = 0;
  for (let index = 0; index < mac.length; index += 1) diff |= mac.charCodeAt(index) ^ expected.charCodeAt(index);
  if (diff !== 0) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(body)));
    if (payload.e && payload.e < Math.floor(Date.now() / 86_400_000)) return null;
    if (!['save', 'applied', 'snooze', 'dismiss', 'undo'].includes(payload.a)) return null;
    if (typeof payload.k !== 'string' || payload.k.length > 120) return null;
    return payload;
  } catch {
    return null;
  }
}
