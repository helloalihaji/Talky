// Verifies the Worker's Web Push implementation (RFC 8291 aes128gcm + RFC 8292 VAPID) by decrypting
// its output with an independent implementation built on Node's crypto (HKDF, ECDH, AES-GCM).
import { test, expect } from '@playwright/test';
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify, webcrypto } from 'node:crypto';
import { sendPush } from '../worker/push';
import type { Env } from '../worker/env';

const b64url = (b: Uint8Array | Buffer) => Buffer.from(b).toString('base64url');

test('push payload decrypts with the subscriber keys and the VAPID JWT verifies', async () => {
  // Server (VAPID) key pair
  const vapid = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const vapidPub = new Uint8Array(await webcrypto.subtle.exportKey('raw', vapid.publicKey));
  const env = {
    VAPID_PUBLIC_KEY: b64url(vapidPub),
    VAPID_PRIVATE_KEY: (await webcrypto.subtle.exportKey('jwk', vapid.privateKey)).d!,
    VAPID_SUBJECT: 'https://talky.example',
  } as Env;

  // Browser (user agent) subscription keys
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const auth = randomBytes(16);
  const sub = { endpoint: 'https://push.example.com/send/abc123', keys: { p256dh: b64url(ua.getPublicKey()), auth: b64url(auth) } };

  let captured: { url: string; headers: Headers; body: Uint8Array } | null = null;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    captured = { url, headers: new Headers(init.headers), body: new Uint8Array(init.body as ArrayBuffer) };
    return new Response(null, { status: 201 });
  }) as typeof fetch;
  try {
    const outcome = await sendPush(env, sub, { title: 'Ali wants to talk', body: 'Open Talky to hear them.' });
    expect(outcome).toBe('sent');
  } finally {
    globalThis.fetch = realFetch;
  }

  const req = captured!;
  expect(req.url).toBe(sub.endpoint);
  expect(req.headers.get('content-encoding')).toBe('aes128gcm');

  // ---- decrypt (RFC 8291 section 3.4 / RFC 8188 section 2)
  const body = Buffer.from(req.body);
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const ciphertext = body.subarray(21 + idlen);
  expect(rs).toBe(4096);
  expect(idlen).toBe(65);

  const ecdhSecret = ua.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, auth, keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  const plain = Buffer.concat([decipher.update(ciphertext.subarray(0, ciphertext.length - 16)), decipher.final()]);
  expect(plain[plain.length - 1]).toBe(2); // last-record delimiter
  expect(JSON.parse(plain.subarray(0, plain.length - 1).toString())).toEqual({ title: 'Ali wants to talk', body: 'Open Talky to hear them.' });

  // ---- VAPID header
  const m = req.headers.get('authorization')!.match(/^vapid t=([^,]+), k=(.+)$/)!;
  expect(m[2]).toBe(env.VAPID_PUBLIC_KEY);
  const [h, c, s] = m[1].split('.');
  const claims = JSON.parse(Buffer.from(c, 'base64url').toString());
  expect(claims.aud).toBe('https://push.example.com');
  expect(claims.sub).toBe('https://talky.example');
  expect(claims.exp).toBeGreaterThan(Date.now() / 1000);
  const key = createPublicKey({
    key: { kty: 'EC', crv: 'P-256', x: b64url(vapidPub.subarray(1, 33)), y: b64url(vapidPub.subarray(33, 65)) },
    format: 'jwk',
  });
  const ok = verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'));
  expect(ok).toBe(true);
});

test('expired subscriptions are reported as gone', async () => {
  const vapid = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const env = {
    VAPID_PUBLIC_KEY: b64url(new Uint8Array(await webcrypto.subtle.exportKey('raw', vapid.publicKey))),
    VAPID_PRIVATE_KEY: (await webcrypto.subtle.exportKey('jwk', vapid.privateKey)).d!,
  } as Env;
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(null, { status: 410 })) as unknown as typeof fetch;
  try {
    const outcome = await sendPush(env, { endpoint: 'https://push.example.com/x', keys: { p256dh: b64url(ua.getPublicKey()), auth: b64url(randomBytes(16)) } }, {});
    expect(outcome).toBe('gone');
  } finally {
    globalThis.fetch = realFetch;
  }
});
