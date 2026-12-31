import { createSpotify } from './spotify.js';
import { CLIENT_ID } from './config.js';
import { DEFAULT_BPM, addTap, tempo, levelsAt } from './beat.js';

const $ = (id) => document.getElementById(id);
const redirectUri = new URL('./', location.href).href;
const spotify = createSpotify({ clientId: CLIENT_ID, redirectUri });

let playback = null;      // última respuesta de Spotify
let receivedAt = 0;
let generation = 0;       // descarta lecturas anteriores a una acción
let busy = false;
let pollTimer = 0;
let noticeSticky = null;  // aviso que depende del estado
let noticeTimer = 0;

// ---------- utilidades ----------

const clock = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

const duration = () => playback?.item?.duration_ms ?? 0;

function progress() {
  if (!playback) return 0;
  const elapsed = playback.is_playing ? performance.now() - receivedAt : 0;
  return Math.min((playback.progress_ms ?? 0) + elapsed, duration() || Infinity);
}

// ---------- avisos ----------

function showNotice(text, actions = []) {
  $('notice').hidden = false;
  if ($('notice-text').textContent !== text) $('notice-text').textContent = text;
  $('notice-actions').replaceChildren(...actions.map(([label, run]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pill';
    b.textContent = label;
    b.onclick = run;
    return b;
  }));
}

function setStateNotice(text, actions) {
  noticeSticky = text ? [text, actions] : null;
  if (noticeTimer) return;
  if (noticeSticky) showNotice(...noticeSticky);
  else $('notice').hidden = true;
}

function flash(text) {
  clearTimeout(noticeTimer);
  showNotice(text);
  noticeTimer = setTimeout(() => {
    noticeTimer = 0;
    if (noticeSticky) showNotice(...noticeSticky);
    else $('notice').hidden = true;
  }, 6000);
}

function handleError(err) {
  if (err.kind === 'session') return showLogin(err.message);
  if (err.kind === 'no_device') {
    playback = null;
    render();
    showNoDevice();
    return;
  }
  if (err.kind) return flash(err.message);
  console.error(err);
  flash('Algo falló en el reproductor.');
}

const showNoDevice = () => setStateNotice(
  'No hay ningún dispositivo activo. Abre Spotify, pon algo a sonar y vuelve aquí.',
  [['Ver dispositivos', openDevices], ['Reintentar', () => refresh()]]);

// ---------- pantallas ----------

function showLogin(message) {
  clearTimeout(pollTimer);
  clearTimeout(noticeTimer);
  noticeTimer = 0;
  generation++;
  playback = null;
  $('login').hidden = false;
  $('controls').hidden = true;
  $('handoff').hidden = true;
  $('devices-panel').hidden = true;
  $('m-logout').hidden = true;
  $('m-devices').disabled = true;
  render();
  setStateNotice(message);
}

function showPlayer() {
  $('login').hidden = true;
  $('controls').hidden = false;
  $('m-logout').hidden = false;
  $('m-devices').disabled = false;
  refresh();
}

// ---------- estado ----------

function schedule(ms) {
  clearTimeout(pollTimer);
  if (!document.hidden && spotify.isLoggedIn()) pollTimer = setTimeout(refresh, ms);
}

async function refresh() {
  clearTimeout(pollTimer);
  const mine = ++generation;
  let wait = 4000;
  try {
    const data = await spotify.playback();
    if (mine !== generation) return;
    playback = data;
    receivedAt = performance.now();
    render();
    if (!data?.device) showNoDevice();
    else if (data.device.is_restricted) {
      setStateNotice(`«${data.device.name}» no admite control remoto. Elige otro dispositivo.`,
        [['Ver dispositivos', openDevices]]);
    } else setStateNotice(null);
    if (!data?.is_playing) wait = 6000;
  } catch (err) {
    if (mine !== generation) return;
    if (err.kind === 'session') return showLogin(err.message);
    wait = err.retryAfter ? err.retryAfter * 1000 : 10000;
    setStateNotice(err.message, [['Reintentar', () => refresh()]]);
  }
  schedule(wait);
}

// Ejecuta una orden, refleja el cambio al momento y luego confirma con Spotify.
async function act(command, optimistic) {
  if (busy) return;
  busy = true;
  generation++;
  clearTimeout(pollTimer);
  render();
  let wait = 700;
  try {
    await command();
    if (optimistic && playback) {
      const at = progress();
      playback.progress_ms = at;
      receivedAt = performance.now();
      optimistic(playback);
    }
  } catch (err) {
    if (err.retryAfter) wait = err.retryAfter * 1000;
    handleError(err);
  } finally {
    busy = false;
    render();
    schedule(wait);
  }
}

// ---------- pintado ----------

let shownTitle = '';
function setTitle(text) {
  if (text === shownTitle) return;
  shownTitle = text;
  const el = $('title');
  el.classList.remove('run');
  el.textContent = text;
  if (el.scrollWidth <= el.parentElement.clientWidth) return;
  el.textContent = `${text}  ***  ${text}  ***  `;
  el.style.setProperty('--dur', `${Math.max(8, el.textContent.length * 0.17)}s`);
  el.classList.add('run');
}

function render() {
  const item = playback?.item;
  const device = playback?.device;
  const no = playback?.actions?.disallows ?? {};
  const usable = Boolean(device) && !device.is_restricted && !busy;

  let title = 'BELLAKÓFONO';
  if (item) {
    const who = item.artists?.map((a) => a.name).join(', ') ?? item.show?.name ?? '';
    title = who ? `${who} - ${item.name}` : item.name;
  } else if (playback?.currently_playing_type === 'ad') title = 'Publicidad';
  else if (device) title = 'Sin información de la pista';
  setTitle(title);

  $('state-icon').textContent = playback?.is_playing ? '▶' : item && progress() > 0 ? '❚❚' : '■';
  $('duration').textContent = item ? clock(duration()) : '-:--';
  $('device-name').textContent = device ? device.name : 'Sin dispositivo';
  $('open-spotify').href = item?.external_urls?.spotify ?? 'https://open.spotify.com';

  const repeat = playback?.repeat_state ?? 'off';
  const shuffle = Boolean(playback?.shuffle_state);
  $('c-shuffle').classList.toggle('on', shuffle);
  $('c-repeat').classList.toggle('on', repeat !== 'off');
  $('c-repeat').textContent = repeat === 'track' ? 'REP 1' : 'REPETIR';
  $('b-repeat').dataset.mode = repeat;
  $('b-shuffle').setAttribute('aria-pressed', shuffle);
  $('b-repeat').setAttribute('aria-pressed', repeat !== 'off');
  $('b-repeat').setAttribute('aria-label', { off: 'Repetir', context: 'Repetir todo', track: 'Repetir una' }[repeat]);

  // Play y pausa se deciden al pulsar; aquí solo se bloquean si Spotify los prohíbe.
  $('b-play').disabled = !usable;
  $('b-pause').disabled = !usable;
  $('b-stop').disabled = !usable || !item;
  $('b-prev').disabled = !usable || Boolean(no.skipping_prev);
  $('b-next').disabled = !usable || Boolean(no.skipping_next);
  $('b-shuffle').disabled = !usable || Boolean(no.toggling_shuffle);
  $('b-repeat').disabled = !usable || Boolean(no.toggling_repeat_context && no.toggling_repeat_track);
  seek.enable(usable && Boolean(item) && !no.seeking);

  const canVolume = Boolean(device?.supports_volume) && !device.is_restricted;
  $('volume-row').hidden = !canVolume;
  $('volume-hint').hidden = !device || canVolume;
  if (canVolume) volume.set((device.volume_percent ?? 0) / 100);

  renderTime();
}

function renderTime() {
  if (!seek.dragging) {
    const at = progress();
    $('time').textContent = clock(at);
    seek.set(duration() ? at / duration() : 0);
    $('seek').setAttribute('aria-valuetext', `${clock(at)} de ${clock(duration())}`);
  }
  if (playback?.is_playing && duration() && progress() >= duration() && !busy) {
    // La pista terminó: preguntar ya en vez de esperar al siguiente sondeo.
    receivedAt = performance.now();
    playback.progress_ms = 0;
    schedule(800);
  }
}

// ---------- deslizadores ----------

function slider(el, { onMove, onCommit, step = 0.05 }) {
  let value = 0;
  let enabled = true;
  const api = {
    dragging: false,
    set(v) {
      if (api.dragging) return;
      value = Math.min(1, Math.max(0, v || 0));
      paint();
    },
    enable(on) {
      enabled = on;
      el.setAttribute('aria-disabled', !on);
    },
  };
  const paint = () => {
    el.style.setProperty('--p', `${value * 100}%`);
    el.setAttribute('aria-valuemin', 0);
    el.setAttribute('aria-valuemax', 100);
    el.setAttribute('aria-valuenow', Math.round(value * 100));
  };
  const fromEvent = (e) => {
    const box = el.getBoundingClientRect();
    value = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
    paint();
    onMove?.(value);
  };
  el.addEventListener('pointerdown', (e) => {
    if (!enabled) return;
    api.dragging = true;
    el.setPointerCapture(e.pointerId);
    fromEvent(e);
  });
  el.addEventListener('pointermove', (e) => { if (api.dragging) fromEvent(e); });
  el.addEventListener('pointerup', (e) => {
    if (!api.dragging) return;
    fromEvent(e);
    api.dragging = false;
    onCommit(value);
  });
  el.addEventListener('pointercancel', () => { api.dragging = false; renderTime(); });
  el.addEventListener('keydown', (e) => {
    const dir = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
    if (!dir || !enabled) return;
    e.preventDefault();
    value = Math.min(1, Math.max(0, value + dir * step));
    paint();
    onCommit(value);
  });
  return api;
}

const seek = slider($('seek'), {
  onMove: (v) => { $('time').textContent = clock(v * duration()); },
  onCommit: (v) => {
    const ms = Math.min(v * duration(), Math.max(0, duration() - 1000));
    act(() => spotify.seek(ms), (p) => { p.progress_ms = ms; });
  },
});

const volume = slider($('vol'), {
  onCommit: (v) => act(() => spotify.volume(v * 100), (p) => { p.device.volume_percent = v * 100; }),
});

// ---------- botones ----------

$('b-play').onclick = () => {
  if (playback?.is_playing) return;
  act(spotify.play, (p) => { p.is_playing = true; });
};
$('b-pause').onclick = () => {
  if (!playback?.is_playing) return;
  act(spotify.pause, (p) => { p.is_playing = false; });
};
$('b-stop').onclick = () => act(async () => {
  if (playback.is_playing) await spotify.pause();
  await spotify.seek(0);
}, (p) => { p.is_playing = false; p.progress_ms = 0; });
$('b-prev').onclick = () => act(spotify.previous);
$('b-next').onclick = () => act(spotify.next);
$('b-shuffle').onclick = () => {
  const on = !playback.shuffle_state;
  act(() => spotify.shuffle(on), (p) => { p.shuffle_state = on; });
};
$('b-repeat').onclick = () => {
  const mode = { off: 'context', context: 'track', track: 'off' }[playback.repeat_state ?? 'off'];
  act(() => spotify.repeat(mode), (p) => { p.repeat_state = mode; });
};

async function openDevices() {
  $('help-panel').hidden = true;
  $('devices-panel').hidden = false;
  const list = $('device-list');
  const line = (text) => Object.assign(document.createElement('li'), { textContent: text });
  list.replaceChildren(line('Buscando…'));
  try {
    const devices = await spotify.devices();
    list.replaceChildren(...devices.map((d) => {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pill';
      b.textContent = `${d.is_active ? '● ' : ''}${d.name}${d.is_restricted ? ' (no controlable)' : ''}`;
      b.disabled = d.is_restricted || !d.id;
      b.onclick = () => {
        $('devices-panel').hidden = true;
        act(() => spotify.transfer(d.id));
      };
      li.append(b);
      return li;
    }));
    if (!devices.length) list.replaceChildren(line('Spotify no ve ningún dispositivo. Abre la app y reproduce algo.'));
  } catch (err) {
    list.replaceChildren(line(err.message));
    if (err.kind === 'session') showLogin(err.message);
  }
  $('devices-panel').scrollIntoView({ block: 'nearest' });
}

$('m-devices').onclick = () => {
  if ($('devices-panel').hidden) openDevices();
  else $('devices-panel').hidden = true;
};
$('m-help').onclick = () => {
  $('devices-panel').hidden = true;
  $('help-panel').hidden = !$('help-panel').hidden;
};
$('m-logout').onclick = () => { spotify.logout(); showLogin(); };

// ---------- inicio de sesión ----------

$('b-login').onclick = async () => {
  if (CLIENT_ID === 'PENDIENTE') return flash('Falta el Client ID en config.js.');
  location.assign(await spotify.buildAuthUrl());
};

async function finishLogin(params) {
  try {
    await spotify.completeLogin(params);
    setStateNotice(null);
    showPlayer();
  } catch (err) {
    if (err.kind === 'wrong_context') {
      const link = `${redirectUri}?${params}`;
      showLogin(err.message);
      $('login').hidden = true;
      $('handoff').hidden = false;
      $('b-copy').onclick = () => navigator.clipboard.writeText(link)
        .then(() => flash('Enlace copiado.'), () => flash(`Copia este enlace: ${link}`));
    } else showLogin(err.message);
  }
}

$('b-paste').onclick = () => {
  let params;
  try { params = new URL($('paste-input').value.trim()).searchParams; } catch { /* vacío */ }
  if (!params?.get('code')) return flash('Ese enlace no es el de acceso.');
  $('paste-input').value = '';
  finishLogin(params);
};

// ---------- ecualizador decorativo ----------

const canvas = $('eq');
const paintbrush = canvas.getContext('2d');
const levels = new Array(12).fill(0);
const peaks = new Array(12).fill(0);
const calm = matchMedia('(prefers-reduced-motion: reduce)');
let lastDraw = 0;

// Compás marcado a mano, recordado por canción mientras la página esté abierta.
const marked = new Map();
let taps = [];
let tappedTrack = null;

$('b-tap').addEventListener('pointerdown', () => {
  const track = playback?.item?.uri ?? playback?.item?.name;
  if (!track) return;
  if (track !== tappedTrack) taps = [];
  tappedTrack = track;
  taps = addTap(taps, performance.now());
  const bpm = tempo(taps);
  // El último toque fija dónde cae el golpe.
  if (bpm) marked.set(track, { bpm, anchor: progress() });
});

function drawEq(time) {
  requestAnimationFrame(drawEq);
  if (time - lastDraw < 50) return;
  lastDraw = time;
  const moving = playback?.is_playing && !calm.matches;
  const mine = marked.get(playback?.item?.uri ?? playback?.item?.name);
  $('c-bpm').hidden = !mine;
  if (mine) $('c-bpm').textContent = `${mine.bpm} BPM`;
  const beats = (progress() - (mine?.anchor ?? 0)) / (60000 / (mine?.bpm ?? DEFAULT_BPM));
  const targets = moving ? levelsAt(beats, levels.length) : [];
  paintbrush.clearRect(0, 0, canvas.width, canvas.height);
  paintbrush.fillStyle = '#ffffff2e';
  for (let y = 2; y < 80; y += 6) for (let x = 6; x < 192; x += 16) paintbrush.fillRect(x, y, 2, 2);
  paintbrush.fillStyle = '#eef4ff';
  levels.forEach((level, i) => {
    const target = targets[i] ?? 0;
    // Sube de golpe y cae suave, como un vúmetro.
    levels[i] = level + (target - level) * (target > level ? 0.85 : 0.4);
    peaks[i] = Math.max(levels[i], peaks[i] - 0.05);
    const blocks = Math.round(levels[i] * 12);
    for (let b = 0; b <= blocks; b++) paintbrush.fillRect(i * 16, 76 - b * 6, 14, 4);
    paintbrush.fillRect(i * 16, 76 - Math.round(peaks[i] * 12) * 6 - 6, 14, 2);
  });
}

// ---------- arranque ----------

setInterval(renderTime, 250);
requestAnimationFrame(drawEq);

document.addEventListener('visibilitychange', () => {
  if (!spotify.isLoggedIn()) return;
  if (document.hidden) clearTimeout(pollTimer);
  else if ($('login').hidden) refresh();
  else showPlayer();
});

const params = new URLSearchParams(location.search);
if (params.has('code') || params.has('error')) {
  history.replaceState(null, '', location.pathname);
  showLogin();
  finishLogin(params);
} else if (spotify.isLoggedIn()) showPlayer();
else showLogin();
