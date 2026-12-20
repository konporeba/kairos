import assert from 'node:assert/strict';

import { b64url, importVapid, type PushRequest } from '../_shared/webpush.ts';
import { appUrlFrom, declarative, type DeviceRow, type SendDeps, sendToOwner, testNotification } from './send.ts';

async function device(id: string, endpoint: string): Promise<DeviceRow> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return { id, label: `Device ${id}`, endpoint, p256dh: b64url(raw), auth: b64url(crypto.getRandomValues(new Uint8Array(16))) };
}

async function fakeDeps(devices: DeviceRow[], statuses: Record<string, number | Error>) {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'])) as CryptoKeyPair;
  const key = await importVapid(JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)), 'mailto:o@example.com');
  const log: string[] = [];
  const sent: PushRequest[] = [];
  const deps: SendDeps = {
    devices: () => Promise.resolve(devices),
    key: () => Promise.resolve(key),
    post(request) {
      sent.push(request);
      const s = statuses[request.endpoint];
      return s instanceof Error ? Promise.reject(s) : Promise.resolve(s ?? 201);
    },
    succeeded: (id) => Promise.resolve(void log.push(`ok ${id}`)),
    failed: (id) => Promise.resolve(void log.push(`failed ${id}`)),
    remove: (id) => Promise.resolve(void log.push(`removed ${id}`)),
  };
  return { deps, log, sent };
}

Deno.test('sendToOwner: every device gets it; gone devices are removed, failures counted', async () => {
  const devices = [
    await device('a', 'https://web.push.apple.com/a'),
    await device('b', 'https://fcm.googleapis.com/b'),
    await device('c', 'https://updates.push.services.mozilla.com/c'),
    await device('d', 'https://web.push.apple.com/d'),
  ];
  const { deps, log, sent } = await fakeDeps(devices, {
    'https://fcm.googleapis.com/b': 410,
    'https://updates.push.services.mozilla.com/c': 429,
    'https://web.push.apple.com/d': new Error('network down'),
  });
  const results = await sendToOwner(deps, 'owner', testNotification('https://app.example'), { ttl: 300, urgency: 'high' });
  assert.equal(sent.length, 4);
  assert.deepEqual(log, ['ok a', 'removed b', 'failed c', 'failed d']);
  assert.deepEqual(
    results.map((r) => [r.id, r.ok, r.status, r.gone]),
    [['a', true, 201, false], ['b', false, 410, true], ['c', false, 429, false], ['d', false, 0, false]],
  );
  assert.equal(sent[0].headers.Urgency, 'high');
});

Deno.test('sendToOwner: no devices → nothing sent, and the key is not needed', async () => {
  const { deps, sent } = await fakeDeps([], {});
  deps.key = () => Promise.reject(new Error('no key'));
  assert.deepEqual(await sendToOwner(deps, 'owner', testNotification('https://app.example'), { ttl: 60 }), []);
  assert.equal(sent.length, 0);
});

Deno.test('declarative: the WebKit shape with title and navigate', () => {
  assert.deepEqual(declarative({ title: 'T', navigate: 'https://app.example/task/1', tag: 'x' }), {
    web_push: 8030,
    notification: { lang: 'en', dir: 'ltr', title: 'T', navigate: 'https://app.example/task/1', tag: 'x' },
  });
});

Deno.test('appUrlFrom: https or localhost only; trailing slash dropped; production otherwise', () => {
  assert.equal(appUrlFrom('https://preview.example/'), 'https://preview.example');
  assert.equal(appUrlFrom('http://localhost:8081'), 'http://localhost:8081');
  assert.equal(appUrlFrom('http://evil.example'), 'https://kairos.konporeba.workers.dev');
  assert.equal(appUrlFrom(undefined), 'https://kairos.konporeba.workers.dev');
});
