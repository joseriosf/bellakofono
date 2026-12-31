// Ejecutar: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSpotify } from './spotify.js';

function memory(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, v),
    removeItem: (k) => map.delete(k),
  };
}

const json = (status, body, headers = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers });

const logged = (expiresAt = 1e15) => memory({
  'bellakofono.tokens': JSON.stringify({ access: 'a1', refresh: 'r1', expiresAt }),
});

function client(storage, responses) {
  const calls = [];
  const spotify = createSpotify({
    clientId: 'cid',
    redirectUri: 'https://example.test/reproductor/',
    storage,
    fetchFn: async (url, init) => {
      calls.push({ url, init });
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return next;
    },
  });
  return { spotify, calls };
}

test('login: PKCE S256, sin client secret, canjea con el verifier', async () => {
  const storage = memory();
  const { spotify, calls } = client(storage, [
    json(200, { access_token: 'a', refresh_token: 'r', expires_in: 3600 }),
  ]);
  const url = new URL(await spotify.buildAuthUrl());
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://example.test/reproductor/');
  const { verifier, state } = JSON.parse(storage.getItem('bellakofono.pkce'));
  assert.ok(verifier.length >= 43 && verifier.length <= 128);
  await spotify.completeLogin(new URLSearchParams({ code: 'c', state }));
  const body = new URLSearchParams(calls[0].init.body);
  assert.equal(body.get('code_verifier'), verifier);
  assert.equal(body.has('client_secret'), false);
  assert.ok(spotify.isLoggedIn());
});

test('login: state distinto se rechaza sin pedir token', async () => {
  const { spotify, calls } = client(memory(), []);
  await spotify.buildAuthUrl();
  await assert.rejects(
    spotify.completeLogin(new URLSearchParams({ code: 'c', state: 'otro' })), { kind: 'auth' });
  assert.equal(calls.length, 0);
});

test('login: vuelta en otro navegador', async () => {
  const { spotify } = client(memory(), []);
  await assert.rejects(
    spotify.completeLogin(new URLSearchParams({ code: 'c', state: 's' })), { kind: 'wrong_context' });
});

test('token caducado: refresca y conserva el refresh token si no viene otro', async () => {
  const storage = logged(0);
  const { spotify, calls } = client(storage, [
    json(200, { access_token: 'a2', expires_in: 3600 }),
    json(204),
  ]);
  assert.equal(await spotify.playback(), null);
  assert.equal(calls[1].init.headers.Authorization, 'Bearer a2');
  assert.equal(JSON.parse(storage.getItem('bellakofono.tokens')).refresh, 'r1');
});

test('invalid_grant cierra la sesión', async () => {
  const { spotify } = client(logged(0), [json(400, { error: 'invalid_grant' })]);
  await assert.rejects(spotify.play(), { kind: 'session' });
  assert.equal(spotify.isLoggedIn(), false);
});

test('fallo de red al refrescar no cierra la sesión', async () => {
  const { spotify } = client(logged(0), [new TypeError('offline')]);
  await assert.rejects(spotify.play(), { kind: 'network' });
  assert.ok(spotify.isLoggedIn());
});

test('401: refresca y repite una sola vez', async () => {
  const { spotify, calls } = client(logged(), [
    json(401, {}), json(200, { access_token: 'a2', expires_in: 3600 }), json(204),
  ]);
  await spotify.pause();
  assert.equal(calls.length, 3);
});

test('errores: sin dispositivo, rechazo, límite y cuota', async () => {
  const cases = [
    [json(404, { error: { reason: 'NO_ACTIVE_DEVICE' } }), 'no_device'],
    [json(403, { error: { message: 'Restriction violated' } }), 'rejected'],
    [json(429, {}, { 'Retry-After': '7' }), 'rate'],
    [json(429, { error: { reason: 'QUOTA_EXCEEDED' } }), 'quota'],
    [json(502, {}), 'server'],
  ];
  for (const [response, kind] of cases) {
    const { spotify, calls } = client(logged(), [response]);
    await assert.rejects(spotify.next(), { kind });
    assert.equal(calls.length, 1, 'las acciones no se reintentan');
  }
});

test('las acciones con respuesta 200 no vacía no fallan', async () => {
  const { spotify } = client(logged(), [new Response('xyz', { status: 200 })]);
  assert.equal(await spotify.seek(1234.6), null);
});
