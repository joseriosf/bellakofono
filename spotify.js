// Spotify: OAuth PKCE (sin Client Secret) y llamadas a la Web API.

const ACCOUNTS = 'https://accounts.spotify.com';
const API = 'https://api.spotify.com/v1';
export const SCOPES = 'user-read-playback-state user-modify-playback-state';

const TOKENS = 'bellakofono.tokens';
const PKCE = 'bellakofono.pkce';

export class SpotifyError extends Error {
  constructor(kind, message, extra = {}) {
    super(message);
    this.name = 'SpotifyError';
    this.kind = kind;
    Object.assign(this, extra);
  }
}

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function createSpotify({
  clientId,
  redirectUri,
  storage = globalThis.localStorage,
  fetchFn = (...args) => globalThis.fetch(...args),
  cryptoApi = globalThis.crypto,
  now = () => Date.now(),
}) {
  let refreshing = null;

  const read = (key) => {
    try { return JSON.parse(storage.getItem(key)); } catch { return null; }
  };
  const write = (key, value) => storage.setItem(key, JSON.stringify(value));

  const random = (n) => base64url(cryptoApi.getRandomValues(new Uint8Array(n)));

  const sessionExpired = () => new SpotifyError(
    'session', 'Tu sesión de Spotify caducó. Vuelve a conectar.');

  const network = () => new SpotifyError(
    'network', 'No hay conexión con Spotify. Revisa tu internet.');

  async function buildAuthUrl() {
    const verifier = random(64);
    const state = random(16);
    const digest = await cryptoApi.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    write(PKCE, { verifier, state });
    const query = new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: SCOPES,
      state,
      code_challenge_method: 'S256',
      code_challenge: base64url(new Uint8Array(digest)),
    });
    return `${ACCOUNTS}/authorize?${query}`;
  }

  async function tokenRequest(params) {
    let res;
    try {
      res = await fetchFn(`${ACCOUNTS}/api/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: clientId, ...params }).toString(),
      });
    } catch { throw network(); }
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data;
    if (data.error === 'invalid_grant') throw sessionExpired();
    throw new SpotifyError('auth',
      `Spotify no aceptó el inicio de sesión (${data.error_description || data.error || res.status}).`,
      { status: res.status });
  }

  function saveTokens(data, previousRefresh) {
    const tokens = {
      access: data.access_token,
      refresh: data.refresh_token || previousRefresh,
      expiresAt: now() + data.expires_in * 1000,
    };
    write(TOKENS, tokens);
    return tokens;
  }

  // params: URLSearchParams de la URL de vuelta.
  async function completeLogin(params) {
    const pkce = read(PKCE);
    if (params.get('error')) {
      throw new SpotifyError('auth', params.get('error') === 'access_denied'
        ? 'Cancelaste el permiso en Spotify.'
        : `Spotify devolvió un error: ${params.get('error')}`);
    }
    if (!pkce) {
      throw new SpotifyError('wrong_context',
        'El inicio de sesión volvió a un navegador distinto del que lo empezó.');
    }
    if (params.get('state') !== pkce.state || !params.get('code')) {
      throw new SpotifyError('auth', 'El inicio de sesión no coincide. Vuelve a intentarlo.');
    }
    const data = await tokenRequest({
      grant_type: 'authorization_code',
      code: params.get('code'),
      redirect_uri: redirectUri,
      code_verifier: pkce.verifier,
    });
    storage.removeItem(PKCE);
    saveTokens(data);
  }

  const isLoggedIn = () => Boolean(read(TOKENS)?.refresh);
  const logout = () => { storage.removeItem(TOKENS); storage.removeItem(PKCE); };

  async function accessToken(force = false) {
    const tokens = read(TOKENS);
    if (!tokens?.refresh) throw sessionExpired();
    if (!force && now() < tokens.expiresAt - 60_000) return tokens.access;
    refreshing ??= tokenRequest({ grant_type: 'refresh_token', refresh_token: tokens.refresh })
      .then((data) => saveTokens(data, tokens.refresh).access)
      .catch((err) => {
        if (err.kind === 'session') logout();
        throw err;
      })
      .finally(() => { refreshing = null; });
    return refreshing;
  }

  async function toError(res) {
    const body = await res.json().catch(() => ({}));
    const reason = body.error?.reason;
    const detail = body.error?.message || '';
    const extra = { status: res.status, reason };
    if (res.status === 429) {
      if (reason === 'QUOTA_EXCEEDED') {
        return new SpotifyError('quota',
          'Se agotó la cuota de tu app de Spotify. Prueba más tarde.', { ...extra, retryAfter: 300 });
      }
      const retryAfter = Number(res.headers.get('Retry-After')) || 5;
      return new SpotifyError('rate',
        `Demasiadas peticiones. Espera ${retryAfter} s.`, { ...extra, retryAfter });
    }
    if (reason === 'NO_ACTIVE_DEVICE' || /no active device/i.test(detail)) {
      return new SpotifyError('no_device',
        'No hay ningún dispositivo activo. Abre Spotify y pon algo a sonar.', extra);
    }
    if (reason === 'PREMIUM_REQUIRED' || /premium/i.test(detail)) {
      return new SpotifyError('premium', 'Spotify exige una cuenta Premium para esto.', extra);
    }
    if (res.status >= 500) {
      return new SpotifyError('server', 'Spotify tiene problemas ahora mismo. Prueba otra vez.', extra);
    }
    return new SpotifyError('rejected',
      `Spotify rechazó la acción (${res.status}${detail ? `: ${detail}` : ''}).`, extra);
  }

  async function request(method, path, { query, body } = {}) {
    const url = API + path + (query ? `?${new URLSearchParams(query)}` : '');
    const send = async (token) => {
      try {
        return await fetchFn(url, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            ...(body && { 'Content-Type': 'application/json' }),
          },
          body: body && JSON.stringify(body),
        });
      } catch { throw network(); }
    };
    let res = await send(await accessToken());
    // Un 401 significa que no se ejecutó nada: es seguro repetir una vez.
    if (res.status === 401) {
      res = await send(await accessToken(true));
      if (res.status === 401) { logout(); throw sessionExpired(); }
    }
    if (!res.ok) throw await toError(res);
    if (res.status === 204 || method !== 'GET') return null;
    return res.json().catch(() => null);
  }

  return {
    buildAuthUrl,
    completeLogin,
    isLoggedIn,
    logout,
    playback: () => request('GET', '/me/player', { query: { additional_types: 'episode' } }),
    devices: async () => (await request('GET', '/me/player/devices'))?.devices ?? [],
    play: () => request('PUT', '/me/player/play'),
    pause: () => request('PUT', '/me/player/pause'),
    next: () => request('POST', '/me/player/next'),
    previous: () => request('POST', '/me/player/previous'),
    seek: (ms) => request('PUT', '/me/player/seek', { query: { position_ms: Math.round(ms) } }),
    volume: (pct) => request('PUT', '/me/player/volume', { query: { volume_percent: Math.round(pct) } }),
    shuffle: (on) => request('PUT', '/me/player/shuffle', { query: { state: on } }),
    repeat: (mode) => request('PUT', '/me/player/repeat', { query: { state: mode } }),
    transfer: (id) => request('PUT', '/me/player', { body: { device_ids: [id] } }),
  };
}
