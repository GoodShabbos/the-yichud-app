// Web Push: encryption from RFC 8291, sender identity (VAPID) from RFC 8292.
const enc = new TextEncoder();
const from64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const to64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const join = (...parts) => new Uint8Array(parts.flatMap((p) => [...p]));

async function hkdf(secret, salt, info, bytes) {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

async function encrypt({ p256dh, auth }, text) {
  const theirs = from64(p256dh), salt = crypto.getRandomValues(new Uint8Array(16));
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const ours = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const theirKey = await crypto.subtle.importKey('raw', theirs, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: theirKey }, pair.privateKey, 256));
  const secret = await hkdf(shared, from64(auth), join(enc.encode('WebPush: info\0'), theirs, ours), 32);
  const key = await crypto.subtle.importKey('raw', await hkdf(secret, salt, enc.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']);
  const iv = await hkdf(secret, salt, enc.encode('Content-Encoding: nonce\0'), 12);
  const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, join(enc.encode(text), [2]));
  return join(salt, [0, 0, 16, 0], [ours.length], ours, new Uint8Array(body)); // record size 4096
}

async function identity(endpoint, env) {
  const pub = from64(env.PUSH_PUBLIC_KEY);
  const key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', d: env.PUSH_PRIVATE_KEY, x: to64(pub.slice(1, 33)), y: to64(pub.slice(33)) },
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const part = (o) => to64(enc.encode(JSON.stringify(o)));
  const claims = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 3600, sub: 'mailto:goodshabbos@protonmail.com' })}`;
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(claims));
  return `vapid t=${claims}.${to64(signature)}, k=${env.PUSH_PUBLIC_KEY}`;
}

export async function pushRequest(sub, message, env) {
  return {
    url: sub.endpoint, method: 'POST', body: await encrypt(sub, JSON.stringify(message)),
    headers: { authorization: await identity(sub.endpoint, env), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '1800', urgency: 'high' },
  };
}
