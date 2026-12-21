import assert from 'node:assert/strict';

import { b64url, type Bytes, buildPush, encryptPayload, fromB64url, importVapid, pushResult, pushTopic, refusalReason, vapidToken } from './webpush.ts';

const enc = new TextEncoder();

async function hkdf(salt: Bytes, ikm: Bytes, info: Bytes, bytes: number) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

/** A browser's side: a P-256 key pair and an auth secret, as PushSubscription.toJSON() gives them. */
async function browser() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
  const publicRaw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { pair, publicRaw, auth, sub: { endpoint: 'https://web.push.apple.com/QGxx', p256dh: b64url(publicRaw), auth: b64url(auth) } };
}

/** Decrypts as the browser would (RFC 8291 receiver side), so the test checks the format, not our own code. */
async function decrypt(b: Awaited<ReturnType<typeof browser>>, body: Bytes): Promise<string> {
  const salt = body.slice(0, 16);
  const rs = new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0);
  assert.equal(rs, 4096);
  const idlen = body[20];
  const asPublic = body.slice(21, 21 + idlen);
  const cipher = body.slice(21 + idlen);
  const as = await crypto.subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: as }, b.pair.privateKey, 256));
  const info = new Uint8Array([...enc.encode('WebPush: info\0'), ...b.publicRaw, ...asPublic]);
  const ikm = await hkdf(b.auth, shared, info, 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, cipher));
  assert.equal(plain[plain.length - 1], 2, 'last-record delimiter');
  return new TextDecoder().decode(plain.slice(0, -1));
}

async function vapidPair() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { pair, jwkText: JSON.stringify(jwk) };
}

Deno.test('encryptPayload: the browser can decrypt it (aes128gcm)', async () => {
  const b = await browser();
  const body = await encryptPayload(b.sub, enc.encode('{"hello":"world"}'));
  assert.equal(await decrypt(b, body), '{"hello":"world"}');
});

Deno.test('vapidToken: an ES256 JWT for the push origin, verifiable with the public key', async () => {
  const { pair, jwkText } = await vapidPair();
  const key = await importVapid(jwkText, 'mailto:owner@example.com');
  const token = await vapidToken(key, 'https://web.push.apple.com/QGxx', 1_000_000);
  const [h, c, s] = token.split('.');
  assert.deepEqual(JSON.parse(new TextDecoder().decode(fromB64url(h))), { typ: 'JWT', alg: 'ES256' });
  assert.deepEqual(JSON.parse(new TextDecoder().decode(fromB64url(c))), {
    aud: 'https://web.push.apple.com',
    exp: 1_000_000 + 12 * 3600,
    sub: 'mailto:owner@example.com',
  });
  const valid = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, fromB64url(s), enc.encode(`${h}.${c}`));
  assert.ok(valid);
  const publicRaw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  assert.deepEqual(key.publicRaw, publicRaw);
});

Deno.test('buildPush: headers for aes128gcm, TTL, urgency and a cleaned topic', async () => {
  const b = await browser();
  const { jwkText } = await vapidPair();
  const key = await importVapid(jwkText, 'mailto:owner@example.com');
  const req = await buildPush(key, b.sub, { web_push: 8030 }, { ttl: 3600, urgency: 'high', topic: 'reminder-1234:5678/abcdefghijklmnopqrstuvwxyz' });
  assert.equal(req.endpoint, b.sub.endpoint);
  assert.equal(req.headers['Content-Encoding'], 'aes128gcm');
  assert.equal(req.headers.TTL, '3600');
  assert.equal(req.headers.Urgency, 'high');
  assert.equal(req.headers.Topic, 'reminder-12345678abcdefghijklmno');
  assert.match(req.headers.Authorization, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/);
  assert.equal(await decrypt(b, req.body), '{"web_push":8030}');
});

Deno.test('importVapid refuses a key that is not a P-256 private JWK', async () => {
  await assert.rejects(importVapid('{"kty":"EC","crv":"P-256","x":"a","y":"b"}', 'mailto:x@y.z'));
});

Deno.test('pushResult: 2xx ok, 404/410 gone, others retryable', () => {
  assert.deepEqual(pushResult(201), { ok: true, status: 201, gone: false });
  assert.deepEqual(pushResult(410), { ok: false, status: 410, gone: true });
  assert.deepEqual(pushResult(404), { ok: false, status: 404, gone: true });
  assert.deepEqual(pushResult(429), { ok: false, status: 429, gone: false });
});

Deno.test('pushTopic: always 32 base64url characters, and different days stay different', () => {
  assert.equal(pushTopic('w20261221'), 'w20261221' + '-'.repeat(23));
  assert.notEqual(pushTopic('w20261221'), pushTopic('w20261222'));
  assert.equal(pushTopic('a:b/' + 'c'.repeat(40)), 'ab' + 'c'.repeat(30));
});

Deno.test('refusalReason: Apple\'s reason, plain text, or nothing', () => {
  assert.equal(refusalReason('{"reason":"BadWebPushTopic"}'), 'BadWebPushTopic');
  assert.equal(refusalReason('invalid token\nmore'), 'invalid token');
  assert.equal(refusalReason('<html>Bad Request</html>'), undefined);
  assert.equal(refusalReason(''), undefined);
  assert.equal(refusalReason('x'.repeat(500))?.length, 80);
});
