import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { pushRequest } from './push.js';

test('a browser could verify and decrypt the notification', async () => {
  const phone = crypto.createECDH('prime256v1'), sender = crypto.createECDH('prime256v1');
  phone.generateKeys(); sender.generateKeys();
  const auth = crypto.randomBytes(16);
  const env = { PUSH_PRIVATE_KEY: sender.getPrivateKey().toString('base64url').padStart(43, 'A'), PUSH_PUBLIC_KEY: sender.getPublicKey('base64url') };
  const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/x', p256dh: phone.getPublicKey('base64url'), auth: auth.toString('base64url') };
  const r = await pushRequest(sub, { kind: 'done' }, env);

  const b = Buffer.from(r.body), salt = b.subarray(0, 16), theirs = b.subarray(21, 86), data = b.subarray(86);
  assert.equal(b.readUInt32BE(16), 4096);
  const hkdf = (k, s, i, n) => Buffer.from(crypto.hkdfSync('sha256', k, s, i, n));
  const secret = hkdf(phone.computeSecret(theirs), auth, Buffer.concat([Buffer.from('WebPush: info\0'), phone.getPublicKey(), theirs]), 32);
  const d = crypto.createDecipheriv('aes-128-gcm', hkdf(secret, salt, 'Content-Encoding: aes128gcm\0', 16), hkdf(secret, salt, 'Content-Encoding: nonce\0', 12));
  d.setAuthTag(data.subarray(-16));
  assert.equal(Buffer.concat([d.update(data.subarray(0, -16)), d.final()]).toString(), '{"kind":"done"}\u0002');

  const [, jwt] = r.headers.authorization.match(/t=([^,]+)/), [h, c, s] = jwt.split('.');
  const pub = sender.getPublicKey();
  const key = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } });
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
  assert.equal(JSON.parse(Buffer.from(c, 'base64url')).aud, 'https://fcm.googleapis.com');
});
