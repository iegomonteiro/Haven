// HAVEN — interface e fluxo da sala.
//
// Regras que a interface mostra (e o servidor garante):
// - Só quem transmite vê pause/avanço/encerrar/qualidade.
// - Quem assiste controla só o próprio aparelho: volume, mudo, tela cheia.
// - A qualidade calibra e trava no melhor degrau estável (quality.js);
//   a informação dela fica fora do palco — tela cheia é só o filme.

import { RtcMesh } from './rtc.js';
import { MicController } from './mic.js';
import { FILM_AUDIO_CONSTRAINTS, VOICE_AUDIO_CONSTRAINTS, tuneFilmAudioTrack, tuneVoiceAudioTrack } from './audio.js';
import { QualityLock, STEPS } from './quality.js';
import { preferredTrackIndex, selectTrack, selectorState, trackLabel, SELECTOR_NOTES } from './audiotracks.js';
import { initProfileForm, loadProfile } from './profile.js';
import { avatarUrl } from './account.js';

const $ = (id) => document.getElementById(id);

const state = {
  ws: null,
  selfId: null,
  room: null,
  peers: [],
  streamerId: null,
  stream: null, // { source, title, streamId }
  playback: null, // { playing, time, duration, at }
  localStream: null,
  localSource: null, // 'screen' | 'file' | 'link'
  objectUrl: null,
  micStream: null,
  micOn: false, // faixa viva agora (não é a intenção: ver mic.js)
  micStatus: 'off', // off | on | restoring | blocked
  voiceVolume: Math.min(100, Math.max(0, Number(localStorage.getItem('haven.voiceVolume') ?? 100) || 0)),
  speaking: new Set(),
  quality: new QualityLock(),
  statsTimer: null,
  lastSample: null,
  controlsTimer: null,
  roomName: '',
  poll: null,
};

const isStreamer = () => state.streamerId && state.streamerId === state.selfId;
const someoneStreaming = () => Boolean(state.streamerId);

// ------------------------------------------------------------ utilidades
let toastTimer = null;
function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3400);
}

function fmtTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${rest}` : `${m}:${rest}`;
}

function send(msg) {
  if (state.ws?.readyState === WebSocket.OPEN) state.ws.send(JSON.stringify(msg));
}

// ------------------------------------------------------------ entrada
// A sala é uma página própria (/sala/CODIGO). Com perfil salvo no
// aparelho entra direto; sem perfil, pede nome/cor antes de entrar.
const roomCode = (location.pathname.match(/^\/sala\/([A-Za-z0-9]{4,12})\/?$/)?.[1] || '').toUpperCase();
$('gate-room-code').textContent = roomCode || '------';
$('room-code-label').textContent = roomCode || '------';

const profile = initProfileForm();
let leaving = false;
let joinedRoom = false;

function showOnly(id) {
  for (const elId of ['gate', 'room-loading', 'room-error', 'room']) {
    $(elId).hidden = elId !== id;
  }
  window.scrollTo(0, 0);
}

function gateError(text) {
  const el = $('gate-error');
  el.textContent = text;
  el.hidden = !text;
}

function enterWithProfile() {
  const identity = profile.identity();
  if (!identity.name) {
    gateError('Coloca teu nome para entrar — é assim que a turma te vê na sala.');
    profile.focusName();
    return;
  }
  gateError('');
  showOnly('room-loading');
  connect({ type: 'join', room: roomCode, ...identity });
}

$('gate-enter').addEventListener('click', enterWithProfile);
$('name-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') enterWithProfile();
});

if (!roomCode) {
  showOnly('room-error');
} else if (loadProfile().name) {
  showOnly('room-loading');
  connect({ type: 'join', room: roomCode, ...loadProfile() });
} else {
  showOnly('gate');
}

// Fonte preferida escolhida na home: destaca e põe primeiro no palco livre.
{
  const preferred = localStorage.getItem('haven.source') || 'screen';
  const bySource = { screen: $('share-screen'), file: $('share-file'), link: $('share-link') };
  const chosen = bySource[preferred];
  if (chosen) {
    chosen.classList.remove('btn-ghost');
    chosen.classList.add('btn-primary');
    for (const [source, button] of Object.entries(bySource)) {
      if (source !== preferred) {
        button.classList.remove('btn-primary');
        button.classList.add('btn-ghost');
      }
    }
    $('source-actions').prepend(chosen);
  }
}

// ------------------------------------------------------------ conexão
const mesh = new RtcMesh({
  sendSignal: (to, data) => send({ type: 'signal', to, data }),
  onRemoteStream: (peerId, stream, track) => handleRemoteStream(peerId, stream, track),
  onPeerGone: (peerId) => {
    document.querySelector(`audio[data-voice="${peerId}"]`)?.remove();
    stopLevelMeter(peerId);
    state.speaking.delete(peerId);
  },
});

// Identidade desta aba: recarregar/reconectar com a mesma sessão faz o
// servidor substituir a presença antiga em vez de duplicar a pessoa.
function sessionId() {
  let id = sessionStorage.getItem('haven.session');
  if (!id) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(12)),
      (b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
    sessionStorage.setItem('haven.session', id);
  }
  return id;
}

let reconnectDelay = 1000;
function connect(hello) {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  state.ws = new WebSocket(`${proto}://${location.host}/ws`);
  state.ws.addEventListener('open', () => {
    reconnectDelay = 1000;
    send({ ...hello, sessionId: sessionId() });
  });
  state.ws.addEventListener('message', (event) => {
    try { handleMessage(JSON.parse(event.data)); } catch { /* mensagem inválida */ }
  });
  state.ws.addEventListener('close', () => {
    if (leaving) return;
    if (!joinedRoom) {
      toast('Conexão caiu. Recarrega a página para voltar à sala.');
      return;
    }
    // Caiu no meio da sessão: reconecta sozinho com a mesma sessão.
    // O servidor substitui a presença antiga e a lista converge de
    // novo em todas as telas, sem duplicar ninguém.
    toast('Conexão caiu. Reconectando…');
    setTimeout(() => { if (!leaving) connect(hello); }, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 10_000);
  });
}

function handleMessage(msg) {
  switch (msg.type) {
    case 'error':
      if (msg.code === 'room-not-found' && !joinedRoom) {
        // Sala apagada (deploy/restart do Render free) ou código errado:
        // mensagem clara e caminho de volta para a home, sem loop.
        showOnly('room-error');
      } else if (!joinedRoom) {
        showOnly('gate');
        gateError(msg.message);
      } else {
        toast(msg.message);
      }
      break;

    case 'joined': {
      const rejoining = joinedRoom;
      state.selfId = msg.selfId;
      state.room = msg.room;
      state.peers = msg.peers;
      state.streamerId = msg.streamerId;
      state.stream = msg.stream;
      state.playback = msg.state;
      state.roomName = msg.roomName || '';
      state.poll = msg.poll || null;
      mesh.setSelf(msg.selfId);
      mesh.setFilmStreamId(msg.stream?.streamId ?? state.localStream?.id ?? null);
      if (rejoining) mesh.resetPeers(); // pares antigos morreram com o id antigo
      mesh.syncPeers(msg.peers.map((p) => p.id));
      if (rejoining) { renderPeople(); renderStage(); renderPoll(); } else enterRoom();
      if (rejoining) {
        // Retoma o que esta aba já estava fazendo antes da queda.
        send({ type: 'mic-state', on: state.micStatus === 'on' });
        if (state.micStream) startLevelMeter(state.selfId, state.micStream);
        mic.handleReturn(); // reconectou: mic volta sozinho se estava ligado
        if (state.localStream && !state.streamerId) {
          send({
            type: 'start-stream', source: state.localSource || 'screen',
            title: state.stream?.title || '', streamId: state.localStream.id,
          });
        }
        toast('Reconectado à sala.');
      }
      if (state.stream) recordSessionOnce();
      break;
    }

    case 'presence': {
      const before = new Map(state.peers.map((p) => [p.id, p]));
      state.peers = msg.peers;
      state.streamerId = msg.streamerId;
      mesh.syncPeers(msg.peers.map((p) => p.id));
      for (const peer of msg.peers) {
        if (!before.has(peer.id) && peer.id !== state.selfId) systemChat(`${peer.name} entrou na sala`);
      }
      const now = new Set(msg.peers.map((p) => p.id));
      for (const peer of before.values()) {
        if (!now.has(peer.id) && peer.id !== state.selfId) systemChat(`${peer.name} saiu da sala`);
      }
      renderPeople();
      renderStage();
      // Entrou mais um espectador = mais uma codificação no
      // notebook: o teto automático desce antes de o fps cair.
      if (isStreamer()
        && state.quality.setViewers(Math.max(1, state.peers.length - 1))) {
        mesh.applyStep(state.quality.step);
        renderQualityInfo();
      }
      break;
    }

    case 'chat':
      addChat(msg);
      break;

    case 'reaction':
      floatReaction(msg.emoji);
      break;

    case 'poll':
      state.poll = msg.poll;
      renderPoll();
      break;

    case 'signal':
      mesh.handleSignal(msg.from, msg.data);
      break;

    case 'stream-started':
      state.streamerId = msg.streamerId;
      state.stream = msg.stream;
      mesh.setFilmStreamId(msg.stream?.streamId ?? null);
      state.playback = { playing: true, time: 0, duration: 0, at: Date.now() };
      renderPeople();
      renderStage();
      recordSessionOnce();
      break;

    case 'stream-stopped':
      mesh.setFilmStreamId(null);
      if (!isStreamer()) clearRemoteStage();
      state.streamerId = null;
      state.stream = null;
      state.playback = null;
      renderPeople();
      renderStage();
      break;

    case 'control':
      state.playback = msg.state;
      renderPlayback();
      break;

    case 'quality':
      if (!isStreamer()) renderQualityInfo(msg);
      break;

    default:
      break;
  }
}

function enterRoom() {
  joinedRoom = true;
  $('room-code-label').textContent = state.room;
  showOnly('room'); // a sala é a página: palco visível de cara, sem rolar
  history.replaceState(null, '', `/sala/${state.room}`);
  systemChat(state.roomName
    ? `${state.roomName} — compartilha o código ${state.room} com quem vai assistir.`
    : `Sala ${state.room} — compartilha o código com quem vai assistir.`);
  renderPeople();
  renderStage();
  renderPoll();
  renderInviteFriends();
}

$('copy-code').addEventListener('click', async () => {
  const link = `${location.origin}/sala/${state.room}`;
  try {
    await navigator.clipboard.writeText(link);
    toast('Link da sala copiado');
  } catch {
    toast(`Código da sala: ${state.room}`);
  }
});

$('leave-room').addEventListener('click', () => {
  leaving = true;
  mic.dispose();
  stopStreaming();
  mesh.close();
  state.ws?.close();
  location.href = '/'; // sair da sala volta para a home
});

// ------------------------------------------------------------ pessoas
function renderPeople() {
  const list = $('people');
  list.innerHTML = '';
  $('people-count').textContent = `(${state.peers.length})`;
  for (const peer of state.peers) {
    const li = document.createElement('li');
    li.dataset.peerId = peer.id;
    if (state.speaking.has(peer.id)) li.classList.add('speaking');
    let avatar;
    if (peer.avatarStyle && peer.avatarSeed) {
      avatar = document.createElement('img');
      avatar.className = 'avatar-img small';
      avatar.src = avatarUrl(peer.avatarStyle, peer.avatarSeed);
      avatar.alt = '';
      avatar.loading = 'lazy';
    } else {
      avatar = document.createElement('span');
      avatar.className = 'avatar';
      avatar.style.background = peer.color;
      avatar.textContent = (peer.name[0] || '?').toUpperCase();
    }
    const who = document.createElement('span');
    who.className = 'who';
    who.textContent = peer.id === state.selfId ? `${peer.name} (você)` : peer.name;
    li.append(avatar, who);
    if (peer.id === state.streamerId) {
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = 'transmitindo';
      li.appendChild(tag);
    }
    if (peer.micOn) {
      const mic = document.createElement('span');
      mic.className = 'mic';
      mic.title = 'Microfone ligado';
      mic.textContent = state.speaking.has(peer.id) ? '🔊' : '🎙️';
      li.appendChild(mic);
    }
    list.appendChild(li);
  }
}

// ------------------------------------------------------------ palco
const video = $('stage-video');

function renderStage() {
  const streaming = someoneStreaming();
  const mine = isStreamer();

  // Papel explícito na tela: o CSS usa isto para cada papel ver só
  // os próprios controles (transmitindo / espectador / palco livre).
  $('room').dataset.role = !streaming ? 'livre' : mine ? 'transmitindo' : 'espectador';

  $('stage-empty').hidden = streaming;
  $('controls').hidden = !streaming;
  $('source-actions').hidden = streaming;

  if (!streaming) {
    $('stage-empty-text').textContent = 'Ninguém transmitindo ainda.';
    $('quality-info').hidden = true;
    $('stream-info').textContent = '';
    $('quality-panel').hidden = true;
    $('audio-panel').hidden = true;
    return;
  }

  const streamer = state.peers.find((p) => p.id === state.streamerId);
  const title = state.stream?.title ? ` · ${state.stream.title}` : '';
  $('stream-info').innerHTML = mine
    ? `<strong>Você está transmitindo</strong>${title}`
    : `<strong>${streamer?.name ?? 'Alguém'}</strong> está transmitindo${title}`;

  // Controles da transmissão: só para quem transmite.
  $('btn-playpause').hidden = !mine;
  $('btn-stop').hidden = !mine;
  $('seek-wrap').hidden = !(mine && state.localSource !== 'screen');
  $('viewer-note').hidden = mine;
  $('quality-panel').hidden = !mine;
  $('audio-panel').hidden = !(mine && state.localSource !== 'screen');
  renderPlayback();
  showControls();
}

function renderPlayback() {
  const playing = state.playback?.playing ?? true;
  $('btn-playpause').textContent = playing ? '❚❚' : '▶';
  $('paused-badge').hidden = playing || !someoneStreaming();
  if (state.playback?.duration > 0) {
    const elapsed = playing ? (Date.now() - state.playback.at) / 1000 : 0;
    const time = Math.min(state.playback.time + elapsed, state.playback.duration);
    if (document.activeElement !== $('seek')) {
      $('seek').value = String(Math.round((time / state.playback.duration) * 1000));
    }
    $('time-label').textContent = `${fmtTime(time)} / ${fmtTime(state.playback.duration)}`;
  } else {
    $('time-label').textContent = '';
  }
}
setInterval(() => { if (someoneStreaming() && !isStreamer()) renderPlayback(); }, 1000);

// Controles somem sozinhos no modo imersivo, voltam ao tocar.
function showControls() {
  const controls = $('controls');
  controls.classList.remove('idle');
  clearTimeout(state.controlsTimer);
  if ($('stage').classList.contains('immersive')) {
    state.controlsTimer = setTimeout(() => controls.classList.add('idle'), 3200);
  }
}
$('stage').addEventListener('pointermove', showControls);
$('stage').addEventListener('touchstart', showControls, { passive: true });

// ------------------------------------------------------------ transmitir
async function startStreaming(source, stream, title) {
  // Som do filme sem processamento de voz (ver audio.js): trilha,
  // efeitos e fundo inteiros, não só as vozes.
  for (const track of stream.getAudioTracks()) tuneFilmAudioTrack(track);
  // Filme é movimento: o codificador prioriza fluidez, não nitidez
  // de quadro parado (o contrário é 'detail', para texto/tela).
  for (const track of stream.getVideoTracks()) {
    try { track.contentHint = 'motion'; } catch { /* navegador antigo */ }
  }
  state.localStream = stream;
  state.localSource = source;
  mesh.setLocalStream(stream);
  send({ type: 'start-stream', source, title, streamId: stream.id });

  // Se a pessoa parar pelo botão do navegador, encerra limpo.
  for (const track of stream.getVideoTracks()) {
    track.addEventListener('ended', () => { if (isStreamer()) stopStreaming(); });
  }

  // Guia de streaming já nasce decodificando no notebook fraco:
  // calibrar a partir de 864p24 evita o sufoco inicial de 1080p.
  // Arquivo local é leve (decodificação por hardware, sem captura
  // de guia) e pode mirar 1080p24. Com 2+ espectadores o teto
  // automático é 720p24 (cada um é uma codificação a mais).
  state.quality.reset(source === 'screen' ? 2 : 1);
  state.quality.setViewers(Math.max(1, state.peers.length - 1));
  state.lastSample = null;
  await mesh.applyStep(state.quality.step);
  startStatsLoop();
  renderStage();
}

function stopStreaming() {
  if (!state.localStream && !isStreamer()) return;
  send({ type: 'stop-stream' });
  stopStatsLoop();
  mesh.setLocalStream(null);
  for (const track of state.localStream?.getTracks() ?? []) track.stop();
  state.localStream = null;
  state.localSource = null;
  if (state.objectUrl) { URL.revokeObjectURL(state.objectUrl); state.objectUrl = null; }
  video.removeAttribute('src');
  video.srcObject = null;
  state.streamerId = null;
  state.stream = null;
  $('audio-panel').hidden = true;
  renderPeople();
  renderStage();
}

$('btn-stop').addEventListener('click', stopStreaming);

$('share-screen').addEventListener('click', async () => {
  try {
    // Pede a guia do navegador, já em tamanho de filme: capturar
    // 1080p30 para depois reduzir é trabalho jogado fora no
    // notebook fraco — e janela menor também faz o streaming
    // entregar uma rendition mais leve para decodificar.
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        width: { ideal: 1280, max: 1600 }, height: { ideal: 720, max: 900 },
        frameRate: { ideal: 24, max: 30 },
        displaySurface: 'browser',
      },
      audio: FILM_AUDIO_CONSTRAINTS,
    });
    video.srcObject = stream;
    video.muted = true; // prévia sem eco; o áudio vai para quem assiste
    await video.play().catch(() => {});
    await startStreaming('screen', stream, 'Guia / tela');
  } catch {
    toast('Não consegui capturar a guia. Se o streaming tiver proteção, o navegador pode entregar a guia preta.');
  }
});

// Seletor de faixa de áudio do arquivo: PT-BR pré-selecionado e em
// destaque quando o navegador expõe as faixas; trocar muda só a
// faixa enabled do elemento, sem derrubar transmissão nem sala.
// Sem faixas expostas (Brave/MKV) ou sem áudio tocável (AC3/DTS),
// aviso honesto em vez de seletor fingido.
function setupAudioTrackSelector(capturedAudioTracks) {
  const tracks = video.audioTracks ? [...video.audioTracks] : [];
  const mode = selectorState(tracks, capturedAudioTracks);
  const select = $('audio-track-select');
  const label = $('audio-track-label');
  const note = $('audio-note');
  select.innerHTML = '';
  if (mode === 'tracks' || mode === 'single') {
    const chosen = selectTrack(tracks, preferredTrackIndex(tracks));
    tracks.forEach((track, index) => {
      const option = document.createElement('option');
      option.value = String(index);
      option.textContent = trackLabel(track, index);
      select.appendChild(option);
    });
    select.value = String(chosen);
    select.disabled = mode === 'single';
    label.hidden = false;
    note.textContent = mode === 'single' ? SELECTOR_NOTES.single : '';
  } else {
    label.hidden = true;
    note.textContent = SELECTOR_NOTES[mode];
  }
  $('audio-panel').hidden = false;
  return mode;
}

$('audio-track-select').addEventListener('change', () => {
  if (!isStreamer() || state.localSource === 'screen') return;
  const tracks = video.audioTracks ? [...video.audioTracks] : [];
  selectTrack(tracks, Number($('audio-track-select').value));
  toast('Faixa de áudio trocada — quem assiste já ouve a nova.');
});

$('share-file').addEventListener('click', () => $('file-input').click());
$('file-input').addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  try {
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = URL.createObjectURL(file);
    video.srcObject = null;
    video.src = state.objectUrl;
    video.muted = false;
    await video.play();
    // Legenda embutida em português, se houver, ligada na prévia.
    for (const track of video.textTracks ?? []) {
      track.mode = /^pt/i.test(track.language || '') ? 'showing' : 'disabled';
    }
    // PT-BR pré-selecionado antes de capturar, quando exposto.
    setupAudioTrackSelector(1);
    // captureStream(24): sem o teto, captura na taxa da tela (60)
    // e o codificador descarta quadro à toa no notebook fraco.
    const stream = video.captureStream ? video.captureStream(24) : video.mozCaptureStream(24);
    await startStreaming('file', stream, file.name);
    broadcastState('play');
    // Estado final honesto: sem áudio capturado, o painel avisa.
    setupAudioTrackSelector(stream.getAudioTracks().length);
  } catch {
    $('audio-panel').hidden = true;
    toast('Não consegui tocar esse arquivo aqui. Tenta um MP4 comum (H.264 + AAC).');
  }
});

$('share-link').addEventListener('click', async () => {
  const url = prompt('Cola o link direto do vídeo (MP4):');
  if (!url) return;
  try {
    video.srcObject = null;
    video.src = url;
    video.crossOrigin = 'anonymous';
    video.muted = false;
    await video.play();
    setupAudioTrackSelector(1);
    const stream = video.captureStream ? video.captureStream(24) : video.mozCaptureStream(24);
    await startStreaming('link', stream, 'Vídeo do link');
    broadcastState('play');
    setupAudioTrackSelector(stream.getAudioTracks().length);
  } catch {
    toast('Esse link não tocou aqui — alguns sites bloqueiam a captura do vídeo.');
  }
});

// ------------------------------------------------------------ controles
// Só quem transmite chega aqui: os botões nem existem para espectador,
// e o servidor ignora comando forjado de qualquer forma.
function broadcastState(action = 'state') {
  if (!isStreamer()) return;
  const fromFile = state.localSource !== 'screen';
  state.playback = {
    playing: fromFile ? !video.paused : state.playback?.playing ?? true,
    time: fromFile ? video.currentTime : 0,
    duration: fromFile && Number.isFinite(video.duration) ? video.duration : 0,
    at: Date.now(),
  };
  send({ type: 'control', action, ...state.playback });
  renderPlayback();
}
setInterval(() => { if (isStreamer() && state.localSource !== 'screen') broadcastState('state'); }, 2000);

$('btn-playpause').addEventListener('click', () => {
  if (!isStreamer()) return;
  if (state.localSource === 'screen') {
    // Pausar a guia = parar de enviar quadros novos; quem assiste vê o aviso.
    const track = state.localStream?.getVideoTracks()[0];
    if (track) track.enabled = !track.enabled;
    state.playback = { playing: track?.enabled ?? true, time: 0, duration: 0, at: Date.now() };
    send({ type: 'control', action: state.playback.playing ? 'play' : 'pause', ...state.playback });
    renderPlayback();
  } else if (video.paused) {
    video.play().then(() => broadcastState('play')).catch(() => {});
  } else {
    video.pause();
    broadcastState('pause');
  }
});

$('seek').addEventListener('change', () => {
  if (!isStreamer() || state.localSource === 'screen' || !Number.isFinite(video.duration)) return;
  video.currentTime = ($('seek').value / 1000) * video.duration;
  broadcastState('seek');
});

// Volume e mudo: do próprio aparelho, para todo mundo.
$('volume').addEventListener('input', () => {
  video.volume = $('volume').value / 100;
  video.muted = video.volume === 0;
  $('btn-mute').textContent = video.muted ? '🔇' : '🔊';
});
$('btn-mute').addEventListener('click', () => {
  video.muted = !video.muted;
  $('btn-mute').textContent = video.muted ? '🔇' : '🔊';
});

// ------------------------------------------------------------ tela cheia
// iPhone: modo imersivo próprio (o Safari não dá tela cheia comum).
// Onde o navegador permite, usa a tela cheia nativa e trava a rotação.
$('btn-fullscreen').addEventListener('click', async () => {
  const stage = $('stage');
  if (stage.classList.contains('immersive')) return exitImmersive();
  if (document.fullscreenElement) return document.exitFullscreen().catch(() => {});

  stage.classList.add('immersive');
  showControls();
  try {
    await stage.requestFullscreen?.();
    await screen.orientation?.lock?.('landscape').catch(() => {});
  } catch { /* imersivo próprio já resolve no iPhone */ }
});

function exitImmersive() {
  $('stage').classList.remove('immersive');
  $('controls').classList.remove('idle');
  screen.orientation?.unlock?.();
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && $('stage').classList.contains('immersive')
      && matchMedia('(pointer: fine)').matches) {
    $('stage').classList.remove('immersive');
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('stage').classList.contains('immersive')) exitImmersive();
});

// ------------------------------------------------------------ receber
function handleRemoteStream(peerId, stream, track) {
  // A transmissão é o fluxo anunciado pelo servidor; o resto é voz.
  if (state.stream && stream.id === state.stream.streamId) {
    if (video.srcObject !== stream) video.srcObject = stream;
    video.muted = false;
    video.play().catch(() => {
      toast('Toca no palco para liberar o som.');
      video.muted = true;
      video.play().catch(() => {});
    });
    renderStage();
    return;
  }
  // Voz de outra pessoa: um <audio> por pessoa, FORA de container
  // escondido e com play() explícito. No iPhone, áudio remoto criado
  // sem gesto do usuário nasce pausado e ninguém ouve nada — era o
  // bug dos dois lados. Se o play for bloqueado, aparece o botão
  // "Liberar som da voz" e qualquer toque na sala tenta de novo.
  let audio = document.querySelector(`audio[data-voice="${peerId}"]`);
  if (!audio) {
    audio = document.createElement('audio');
    audio.dataset.voice = peerId;
    audio.autoplay = true;
    audio.playsInline = true;
    audio.setAttribute('playsinline', '');
    $('voice-audios').appendChild(audio);
  }
  audio.volume = state.voiceVolume / 100;
  audio.muted = false;
  if (audio.srcObject !== stream) audio.srcObject = stream;
  playVoiceAudio(audio);
  if (track?.kind === 'audio') {
    track.onunmute = () => playVoiceAudio(audio);
    track.onended = () => stopLevelMeter(peerId);
  }
  startLevelMeter(peerId, stream);
}

function playVoiceAudio(audio) {
  const attempt = audio.play();
  if (attempt?.catch) {
    attempt.then(() => { $('btn-unlock-audio').hidden = true; }).catch(() => {
      $('btn-unlock-audio').hidden = false;
    });
  }
}

/** Destrava todo o som da sala num gesto do usuário (iOS). */
function unlockAudio() {
  resumeAudioContext();
  document.querySelectorAll('audio[data-voice]').forEach(playVoiceAudio);
  if (video.srcObject && !isStreamer()) {
    video.muted = false;
    video.play().catch(() => {});
  }
}
$('btn-unlock-audio').addEventListener('click', unlockAudio);
document.addEventListener('pointerdown', (event) => {
  unlockAudio();
  // Se o iOS exigiu gesto para devolver o mic, o primeiro toque em
  // qualquer lugar da sala restaura — sem precisar caçar o botão.
  if (!event.target.closest?.('#btn-mic')) mic.retryOnGesture();
}, { passive: true });

// ------------------------------------------------------------ quem fala
// Medidor de nível por fluxo (local e remoto): acende o nome de quem
// está falando, para os dois lados saberem se a voz está chegando.
let audioContext = null;
const levelMeters = new Map(); // peerId -> { analyser, data, streamId }
let levelTimer = null;

function resumeAudioContext() {
  try {
    audioContext ??= new (window.AudioContext || window.webkitAudioContext)();
    // 'interrupted' é o estado do iOS ao trocar de app/bloquear tela.
    if (audioContext.state !== 'running') audioContext.resume().catch(() => {});
  } catch { /* sem medidor, a voz segue normal */ }
  return audioContext;
}

function startLevelMeter(peerId, stream) {
  const ctx = resumeAudioContext();
  if (!ctx || !stream?.getAudioTracks().length) return;
  const existing = levelMeters.get(peerId);
  if (existing?.streamId === stream.id) return;
  stopLevelMeter(peerId);
  try {
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    levelMeters.set(peerId, {
      analyser, source, streamId: stream.id,
      data: new Uint8Array(analyser.fftSize),
    });
  } catch { return; }
  if (!levelTimer) levelTimer = setInterval(updateSpeaking, 140);
}

function stopLevelMeter(peerId) {
  const meter = levelMeters.get(peerId);
  if (!meter) return;
  try { meter.source.disconnect(); } catch { /* já desconectado */ }
  levelMeters.delete(peerId);
}

function updateSpeaking() {
  let changed = false;
  for (const [peerId, meter] of levelMeters) {
    meter.analyser.getByteTimeDomainData(meter.data);
    let sum = 0;
    for (const value of meter.data) {
      const centered = (value - 128) / 128;
      sum += centered * centered;
    }
    const rms = Math.sqrt(sum / meter.data.length);
    const talking = rms > 0.018;
    if (talking !== state.speaking.has(peerId)) {
      if (talking) state.speaking.add(peerId);
      else state.speaking.delete(peerId);
      changed = true;
    }
  }
  if (changed) {
    renderPeople();
    $('btn-mic').classList.toggle('speaking', state.micOn && state.speaking.has(state.selfId));
  }
}

function clearRemoteStage() {
  if (video.srcObject && video.srcObject !== state.localStream) video.srcObject = null;
  $('quality-info').hidden = true;
}

// ------------------------------------------------------------ qualidade
const qualitySelect = $('quality-select');
STEPS.forEach((step, index) => {
  const option = document.createElement('option');
  option.value = String(index);
  option.textContent = `Travar em ${step.label}`;
  qualitySelect.appendChild(option);
});

qualitySelect.addEventListener('change', async () => {
  if (!isStreamer()) return;
  if (qualitySelect.value === 'auto') state.quality.setAuto();
  else state.quality.setManual(Number(qualitySelect.value));
  await mesh.applyStep(state.quality.step);
  renderQualityInfo();
});

$('quality-recalibrate').addEventListener('click', async () => {
  if (!isStreamer()) return;
  state.quality.reset(state.localSource === 'screen' ? 2 : 1);
  state.quality.setViewers(Math.max(1, state.peers.length - 1));
  qualitySelect.value = 'auto';
  await mesh.applyStep(state.quality.step);
  renderQualityInfo();
  toast('Recalibrando a qualidade…');
});

function renderQualityInfo(remote = null) {
  const info = $('quality-info');
  if (!someoneStreaming()) { info.hidden = true; return; }
  info.hidden = false;
  if (remote) {
    // Pausado/cena parada não é qualidade ruim: dizer isso, em vez de
    // mostrar "1 fps" como se a transmissão estivesse quebrada.
    if (remote.paused) {
      info.textContent = `fonte pausada · ${remote.label}${remote.locked ? ' (travada)' : ''}`;
    } else if (remote.static) {
      info.textContent = remote.width
        ? `cena parada · recebendo ${remote.width}×${remote.height} · ${remote.label}${remote.locked ? ' (travada)' : ''}`
        : `cena parada · ${remote.label}`;
    } else {
      info.textContent = remote.width
        ? `recebendo ${remote.width}×${remote.height} · ${Math.round(remote.fps)} fps · ${remote.label}${remote.locked ? ' (travada)' : ''}`
        : remote.label;
    }
    return;
  }
  const stats = state.lastStats;
  if (stats?.paused) {
    info.textContent = `fonte pausada · ${state.quality.describe()}`;
  } else if (stats?.static) {
    info.textContent = `cena parada · ${state.quality.describe()}`;
  } else {
    info.textContent = stats?.width
      ? `${stats.width}×${stats.height} · ${Math.round(stats.fps)} fps · ${stats.mbps.toFixed(1).replace('.', ',')} Mbps · ${state.quality.describe()}`
      : state.quality.describe();
  }
}

// A fonte está pausada? Arquivo/link: o próprio vídeo. Guia: a track
// desligada pelo botão de pause daqui. (Pausar dentro do streaming da
// outra guia a gente não enxerga — isso aparece como cena parada nos
// sinais de captura, e a trava trata do mesmo jeito: não desce.)
function sourcePaused() {
  if (!isStreamer()) return false;
  if (state.localSource === 'screen') {
    const track = state.localStream?.getVideoTracks()[0];
    return track ? !track.enabled : false;
  }
  return video.paused;
}

function startStatsLoop() {
  stopStatsLoop();
  state.statsTimer = setInterval(async () => {
    if (!isStreamer()) return;
    const reading = await mesh.readSendStats(state.lastSample);
    if (!reading) {
      renderQualityInfo();
      return;
    }
    state.lastSample = reading.sample;
    const paused = sourcePaused();
    // Cena parada: fonte entregando quase nada e nenhuma limitação.
    // O codificador pula quadro porque não há quadro novo — isso não
    // é travamento e não pode derrubar a calibração (foi o que travou
    // o filme em 540p com ele pausado).
    const still = !paused
      && reading.limitation === 'none'
      && reading.fps < 4
      && (reading.sourceFps === null || reading.sourceFps < 4);
    state.lastStats = { ...reading, paused, static: still };

    const before = state.quality.stepIndex;
    const result = state.quality.feed(reading.fps, {
      limitation: reading.limitation,
      sourceFps: reading.sourceFps,
      encodeMs: reading.encodeMs,
      discarded: reading.discarded,
      cpuMs: reading.cpuMs,
      paused,
    });
    if (result === 'dropped' && state.quality.stepIndex !== before) {
      await mesh.applyStep(state.quality.step);
    }
    renderQualityInfo();
    send({
      type: 'quality',
      label: state.quality.step.label,
      locked: state.quality.locked,
      width: reading.width,
      height: reading.height,
      fps: Math.round(reading.fps),
      mbps: Number(reading.mbps.toFixed(1)),
      paused,
      static: still,
    });
  }, 1000);
}

function stopStatsLoop() {
  clearInterval(state.statsTimer);
  state.statsTimer = null;
  state.lastStats = null;
}

// ------------------------------------------------------------ chat e reações
function addChat({ name, color, text, gif }) {
  const log = $('chat-log');
  const row = document.createElement('div');
  row.className = 'chat-msg';
  const from = document.createElement('span');
  from.className = 'from';
  from.style.color = color;
  from.textContent = name;
  row.append(from, document.createTextNode(text || ''));
  if (gif) {
    const img = document.createElement('img');
    img.className = 'chat-gif';
    img.src = gif;
    img.alt = 'GIF';
    img.loading = 'lazy';
    row.appendChild(img);
  }
  log.appendChild(row);
  log.scrollTop = log.scrollHeight;
}

function systemChat(text) {
  const log = $('chat-log');
  const row = document.createElement('div');
  row.className = 'chat-system';
  row.textContent = text;
  log.appendChild(row);
  log.scrollTop = log.scrollHeight;
}

$('chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('chat-input').value.trim();
  if (!text) return;
  $('chat-input').value = '';
  send({ type: 'chat', text });
});

document.querySelectorAll('[data-reaction]').forEach((button) => {
  button.addEventListener('click', () => send({ type: 'reaction', emoji: button.dataset.reaction }));
});

function floatReaction(emoji) {
  const el = document.createElement('span');
  el.className = 'reaction-float';
  el.textContent = emoji;
  el.style.left = `${8 + Math.random() * 80}%`;
  $('reactions-layer').appendChild(el);
  setTimeout(() => el.remove(), 2700);
}

// ------------------------------------------------------------ voz
// A intenção ("quero falar") é separada do estado da faixa (mic.js):
// trocar de app no iPhone mata/muta a faixa, mas não é ele mutando.
// Ao voltar, o mic restaura sozinho; só o toque em mutar desliga.
// O botão nunca mente: restaurando/bloqueado têm texto próprio.
const mic = new MicController({
  acquire: async () => {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: VOICE_AUDIO_CONSTRAINTS,
    });
    for (const track of stream.getAudioTracks()) tuneVoiceAudioTrack(track);
    return stream;
  },
  onStream: (stream) => {
    state.micStream = stream;
    mesh.setVoiceStream(stream); // replaceTrack nos pares, sem renegociar
    if (stream && state.selfId) startLevelMeter(state.selfId, stream);
  },
  onState: (status) => {
    state.micStatus = status;
    state.micOn = status === 'on';
    if (status !== 'on') state.speaking.delete(state.selfId);
    send({ type: 'mic-state', on: status === 'on' });
    renderMicButton();
  },
  isVisible: () => document.visibilityState === 'visible',
});

function renderMicButton() {
  const button = $('btn-mic');
  const labels = {
    on: '🎙️ Mic ligado — tocar para mutar',
    restoring: '⏳ Restaurando mic… — tocar para mutar',
    blocked: '🎙️ Mic pausado pelo aparelho — tocar para voltar',
    off: '🔇 Mic mudo — tocar para falar',
  };
  button.textContent = labels[state.micStatus] ?? labels.off;
  button.classList.toggle('on', state.micStatus === 'on' || state.micStatus === 'restoring');
  button.setAttribute('aria-pressed', String(mic.wantMic));
}

$('btn-mic').addEventListener('click', async () => {
  unlockAudio();
  const wasOff = !mic.wantMic;
  const ok = await mic.toggle();
  if (wasOff && !ok && mic.status === 'blocked' && !mic.everLive) {
    toast('Não consegui abrir o microfone. Confere a permissão do navegador para este site.');
  }
});
renderMicButton();

// Voltar para a sala restaura tudo sozinho: mic (se estava ligado),
// contexto de áudio e vozes remotas. Cobre troca de app, tela
// bloqueada, bfcache e troca de guia/minimizar no notebook.
function handleReturn() {
  if (document.visibilityState !== 'visible') return;
  unlockAudio();
  mic.handleReturn();
}
document.addEventListener('visibilitychange', handleReturn);
window.addEventListener('pageshow', handleReturn);
window.addEventListener('focus', handleReturn);
navigator.mediaDevices?.addEventListener?.('devicechange', () => mic.handleReturn());

// Volume só da voz, separado do filme, salvo no aparelho.
{
  const slider = $('voice-volume');
  slider.value = String(state.voiceVolume);
  slider.addEventListener('input', () => {
    state.voiceVolume = Number(slider.value);
    localStorage.setItem('haven.voiceVolume', String(state.voiceVolume));
    document.querySelectorAll('audio[data-voice]').forEach((audio) => {
      audio.volume = state.voiceVolume / 100;
    });
    unlockAudio();
  });
}

// ------------------------------------------------------------ GIFs
// Seleção curada de GIFs (CDN do Giphy) + link colado. Busca externa
// exigiria chave de API; assim funciona sem segredo nenhum exposto.
const CURATED_GIFS = [
  'pUeXcg80cO8I8', 'ri3DONNgpGW4w', 'cEYFeDxXg2XqyOEksCY',
  '9xW5R8fKtEVHy', 'Kmt9NT909X2iA', 'l0MYt5jPR6QX5pnqM',
].map((id) => `https://media.giphy.com/media/${id}/giphy.gif`);

function gifUrlFromInput(value) {
  const raw = value.trim();
  const direct = raw.match(/^https:\/\/media\d*\.giphy\.com\/media\/[\w-]+\/giphy\.gif/);
  if (direct) return direct[0];
  const page = raw.match(/giphy\.com\/(?:gifs|stickers)\/(?:[\w-]*-)?([\w]+)/);
  if (page) return `https://media.giphy.com/media/${page[1]}/giphy.gif`;
  if (/^https:\/\/(media\.tenor\.com|c\.tenor\.com)\/.+\.gif/.test(raw)) return raw;
  return '';
}

{
  const grid = $('gif-grid');
  for (const url of CURATED_GIFS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'gif-option';
    const img = document.createElement('img');
    img.src = url;
    img.alt = 'GIF';
    img.loading = 'lazy';
    button.appendChild(img);
    button.addEventListener('click', () => {
      send({ type: 'chat', text: '', gif: url });
      $('gif-picker').hidden = true;
    });
    grid.appendChild(button);
  }
}
$('btn-gif').addEventListener('click', () => {
  $('gif-picker').hidden = !$('gif-picker').hidden;
  $('poll-form').hidden = true;
});
$('gif-send-url').addEventListener('click', () => {
  const url = gifUrlFromInput($('gif-url').value);
  if (!url) return toast('Esse link de GIF não reconheci. Cola um link do Giphy ou Tenor.');
  $('gif-url').value = '';
  $('gif-picker').hidden = true;
  send({ type: 'chat', text: '', gif: url });
});

// ------------------------------------------------------------ enquetes
$('btn-poll').addEventListener('click', () => {
  $('poll-form').hidden = !$('poll-form').hidden;
  $('gif-picker').hidden = true;
});
$('poll-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const question = $('poll-question').value.trim();
  const options = $('poll-options').value.split(',').map((o) => o.trim()).filter(Boolean);
  if (!question || options.length < 2) return toast('Enquete precisa de pergunta e pelo menos duas opções.');
  $('poll-form').hidden = true;
  $('poll-question').value = '';
  $('poll-options').value = '';
  send({ type: 'poll-create', question, options: options.slice(0, 5) });
});

function renderPoll() {
  const card = $('poll-card');
  const poll = state.poll;
  card.hidden = !poll;
  if (!poll) return;
  card.innerHTML = '';
  const title = document.createElement('strong');
  title.textContent = `📊 ${poll.question}`;
  card.appendChild(title);
  poll.options.forEach((option, index) => {
    const count = poll.counts[index] || 0;
    const pct = poll.total ? Math.round((count / poll.total) * 100) : 0;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'poll-option';
    button.disabled = !poll.open;
    button.setAttribute('aria-pressed', String(poll.myVote === index));
    button.innerHTML = '<span class="poll-bar"></span><span class="poll-label"></span><span class="poll-pct"></span>';
    button.querySelector('.poll-bar').style.width = `${pct}%`;
    button.querySelector('.poll-label').textContent = option;
    button.querySelector('.poll-pct').textContent = poll.total ? `${pct}% · ${count}` : '';
    button.addEventListener('click', () => send({ type: 'poll-vote', option: index }));
    card.appendChild(button);
  });
  const foot = document.createElement('div');
  foot.className = 'poll-foot';
  foot.textContent = poll.open ? `${poll.total} voto(s)` : 'Enquete encerrada';
  if (poll.open && (poll.createdBy === state.selfId || isStreamer())) {
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'btn btn-ghost btn-small';
    close.textContent = 'Encerrar';
    close.addEventListener('click', () => send({ type: 'poll-close' }));
    foot.appendChild(close);
  }
  card.appendChild(foot);
}

// ------------------------------------------------------------ conta na sala
// Convite de amigos e histórico: carregados sob demanda, fora do vídeo.
let recordedStreamId = null;
async function recordSessionOnce() {
  const identity = loadProfile();
  if (!identity.userId || !state.stream?.streamId) return;
  if (recordedStreamId === state.stream.streamId) return;
  recordedStreamId = state.stream.streamId;
  try {
    const { recordSession } = await import('./account.js');
    await recordSession(identity.userId, {
      stream_id: state.stream.streamId,
      room_code: state.room,
      room_name: state.roomName || '',
      source: state.stream.source || '',
      title: state.stream.title || '',
      participants: state.peers
        .filter((p) => p.id !== state.selfId)
        .map((p) => p.name),
    });
  } catch { /* histórico nunca atrapalha a sala */ }
}

async function renderInviteFriends() {
  const identity = loadProfile();
  if (!identity.userId) return;
  try {
    const { listFriendships, sendInvite } = await import('./account.js');
    const friendships = (await listFriendships(identity.userId))
      .filter((f) => f.status === 'accepted');
    if (!friendships.length) return;
    $('invite-block').hidden = false;
    const list = $('invite-friends');
    list.innerHTML = '';
    for (const item of friendships) {
      const li = document.createElement('li');
    li.dataset.peerId = peer.id;
    if (state.speaking.has(peer.id)) li.classList.add('speaking');
      li.className = 'simple-row';
      const img = document.createElement('img');
      img.className = 'avatar-img small';
      img.src = avatarUrl(item.other.avatar_style, item.other.avatar_seed);
      img.alt = '';
      const label = document.createElement('span');
      label.textContent = item.other.username;
      const invite = document.createElement('button');
      invite.className = 'btn btn-primary btn-small';
      invite.textContent = 'Convidar';
      invite.addEventListener('click', async () => {
        invite.disabled = true;
        try {
          await sendInvite(identity.userId, item.other.id, state.room, state.roomName);
          invite.textContent = 'Convidado ✓';
        } catch {
          invite.disabled = false;
          toast('Não consegui enviar o convite agora.');
        }
      });
      li.append(img, label, invite);
      list.appendChild(li);
    }
  } catch { /* sem conta, sem bloco de convite */ }
}
