// Web Push over Web Crypto only (RFC 8291 aes128gcm message encryption, RFC 8292 VAPID).
// Written here rather than taken from a library: @pushforge/builder only sends the older
// "aesgcm" encoding (Safari and iOS need aes128gcm), and npm:web-push relies on Node crypto
// that the edge runtime does not reliably provide (S-10 phase 1 trial run).

/** Bytes backed by a plain ArrayBuffer (what Web Crypto accepts). */
export type Bytes = Uint8Array<ArrayBuffer>;

export type Subscription = { endpoint: string; p256dh: string; auth: string };
export type PushOptions = { ttl: number; urgency?: 'very-low' | 'low' | 'normal' | 'high'; topic?: string };
export type PushRequest = { endpoint: string; headers: Record<string, string>; body: Bytes };
export type VapidKey = { privateKey: CryptoKey; publicRaw: Bytes; subject: string };

const enc = new TextEncoder();
const RECORD_SIZE = 4096;

export function b64url(bytes: Bytes): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(text: string): Bytes {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function concat(...parts: Bytes[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

async function hkdf(salt: Bytes, ikm: Bytes, info: Bytes, bytes: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

/** Reads the VAPID private key (a P-256 JWK with d, x, y) set as the VAPID_PRIVATE_JWK secret. */
export async function importVapid(jwkText: string, subject: string): Promise<VapidKey> {
  const jwk = JSON.parse(jwkText) as JsonWebKey;
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.d || !jwk.x || !jwk.y) throw new Error('VAPID key is not a P-256 private JWK');
  const privateKey = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', d: jwk.d, x: jwk.x, y: jwk.y }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const publicRaw = concat(new Uint8Array([4]), fromB64url(jwk.x), fromB64url(jwk.y));
  return { privateKey, publicRaw, subject };
}

/** The VAPID JWT for one push service origin (RFC 8292), valid for 12 hours. */
export async function vapidToken(key: VapidKey, endpoint: string, nowSeconds: number): Promise<string> {
  const header = b64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64url(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: nowSeconds + 12 * 3600, sub: key.subject })));
  const signed = `${header}.${claims}`;
  // Web Crypto returns the raw r||s signature, which is what JWS ES256 expects.
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key.privateKey, enc.encode(signed)));
  return `${signed}.${b64url(sig)}`;
}

/** Encrypts one payload for one subscription (RFC 8291, a single aes128gcm record). */
export async function encryptPayload(sub: Subscription, plaintext: Bytes): Promise<Bytes> {
  const uaPublic = fromB64url(sub.p256dh);
  const authSecret = fromB64url(sub.auth);
  const ua = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const local = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: ua }, local.privateKey, 256));

  const ikm = await hkdf(authSecret, shared, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);

  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  // 0x02 marks the last (and only) record; no padding.
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(plaintext, new Uint8Array([2]))));
  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, RECORD_SIZE);
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, cipher);
}

/**
 * A Topic header push services accept: base64url characters, always 32 of them. A length no
 * base64 text can have (9, say) is suspected of Apple's 400 on the first wrap-up nudge.
 */
export function pushTopic(topic: string): string {
  return topic.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32).padEnd(32, '-');
}

/** Why a push service refused, from its reply: Apple's {"reason"}, else its first line of text. */
export function refusalReason(body: string): string | undefined {
  let text = body.trim();
  try {
    const reason = (JSON.parse(text) as { reason?: unknown } | null)?.reason;
    if (typeof reason === 'string') text = reason;
  } catch {
    if (text.startsWith('<')) return undefined; // an HTML error page says nothing useful
  }
  return text.split('\n')[0].trim().slice(0, 80) || undefined;
}

/** The full HTTP request that delivers `payload` (JSON) to one subscription. */
export async function buildPush(key: VapidKey, sub: Subscription, payload: unknown, options: PushOptions, nowSeconds = Math.floor(Date.now() / 1000)): Promise<PushRequest> {
  const body = await encryptPayload(sub, enc.encode(JSON.stringify(payload)));
  const headers: Record<string, string> = {
    'Content-Encoding': 'aes128gcm',
    'Content-Type': 'application/octet-stream',
    TTL: String(Math.max(0, Math.round(options.ttl))),
    Authorization: `vapid t=${await vapidToken(key, sub.endpoint, nowSeconds)}, k=${b64url(key.publicRaw)}`,
  };
  if (options.urgency) headers.Urgency = options.urgency;
  if (options.topic) headers.Topic = pushTopic(options.topic);
  return { endpoint: sub.endpoint, headers, body };
}

export type PushResult = { ok: boolean; status: number; gone: boolean };

/** What a push service's reply means: 404/410 = the subscription is gone for good. */
export function pushResult(status: number): PushResult {
  return { ok: status >= 200 && status < 300, status, gone: status === 404 || status === 410 };
}
