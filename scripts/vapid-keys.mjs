// Generates the VAPID key pair for reminders (S-10). Run it yourself and set the private key
// as a Supabase function secret; never paste it into chat or commit it:
//   npm run vapid-keys
//   npx supabase secrets set VAPID_PRIVATE_JWK='<the JSON line>' VAPID_SUBJECT='mailto:you@example.com'
// The public key needs no setting: the app asks send-reminders for it (at most daily). After a
// key change each device subscribes again by itself the next time Kairos opens there (it was
// already allowed); until then it gets no reminders.
import { webcrypto } from 'node:crypto';

const { subtle } = webcrypto;
const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const { kty, crv, x, y, d } = await subtle.exportKey('jwk', pair.privateKey);
const raw = Buffer.from(await subtle.exportKey('raw', pair.publicKey)).toString('base64url');

console.log('VAPID_PRIVATE_JWK (secret — Supabase function secret only):');
console.log(JSON.stringify({ kty, crv, x, y, d }));
console.log('\nPublic key (for reference; the app fetches it from send-reminders):');
console.log(raw);
