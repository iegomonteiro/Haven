// HAVEN — interface e fluxo da sala.
//
// Regras que a interface mostra (e o servidor garante):
// - Palco limpo para quem assiste: play/pausa não existe no
//   aparelho dele. Quem transmite arquivo/link controla o player
//   daqui (play/pausa, ±10s, avanço, encerrar, qualidade); na
//   captura de tela/guia manda o reprodutor de origem.
// - Quem assiste controla só o próprio aparelho: volume, mudo, tela cheia.
// - A qualidade calibra e trava no melhor degrau estável (quality.js);
//   a informação dela fica fora do palco — tela cheia é só o filme.

import { RtcMesh } from './rtc.js';
import { MicController } from './mic.js';
import { FILM_AUDIO_CONSTRAINTS, VOICE_AUDIO_CONSTRAINTS, tuneFilmAudioTrack, tuneVoiceAudioTrack } from './audio.js';
import { QualityLock, STEPS } from './quality.js';
import {
  isPortuguese, needsDecodedAudio, preferredTrackIndex, selectTrack,
  selectorState, trackLabel, SELECTOR_NOTES,
} from './audiotracks.js';
import { probeFileTracks } from './container.js';
import { FilmAudioEngine } from './filmaudio.js';
import { initProfileForm, loadProfile } from './profile.js';
import { avatarUrl } from './account.js';
import { assumedBars, detectBars, fillTransform, isBlackFrame, mergeBarSamples } from './display.js';
import { canControlPlayback, clampSeekTime, formatPlaybackTime } from './player.js';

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
  fileRef: null, // arquivo transmitido (para ler/decodificar faixas)
  fileTracks: null, // faixas lidas do contêiner (MKV/MP4)
  audioMode: 'native', // 'native' | 'decoded' (PT-BR decodificado no HAVEN)
  filmAudio: null, // FilmAudioEngine quando audioMode === 'decoded'
  filmMuted: false,
  micStream: null,
  micOn: false, // faixa viva agora (não é a intenção: ver mic.js)
  micStatus: 'off', // off | on | restoring | blocked
  micError: null, // motivo real da última falha de captura
  voiceVolume: Math.min(100, Math.max(0, Number(localStorage.getItem('haven.voiceVolume') ?? 100) || 0)),
  // Mutados só para mim neste aparelho (não afeta os outros nem o
  // filme). Mutado na sala vem na presença (peer.roomMuted) e só
  // quem transmite liga/desliga.
  localMuted: new Set(),
  muteMenuPeerId: null, // pessoa com opções de mute abertas na lista
  speaking: new Set(),
  quality: new QualityLock(),
  statsTimer: null,
  lastSample: null,
  controlsTimer: null,
  // Exibição do espectador: 'ajustar' (quadro inteiro) ou
  // 'preencher' (zoom corta as barras pretas do filme). Guardado
  // no aparelho; não muda nada para quem transmite.
  displayMode: localStorage.getItem('haven.displayMode') === 'preencher' ? 'preencher' : 'ajustar',
  displayZoom: Math.min(1.15, Math.max(0.9, Number(localStorage.getItem('haven.displayZoom')) || 1)),
  displayBars: null, // barras detectadas no vídeo recebido
  displaySamples: [],
  displayStreamId: null,
  displayTimer: null,
  displayToastShown: false,
  roomName: '',
  poll: null,
  systemAudioGuard: null, // abaixa o som do sistema quando alguém fala
  blackWatchTimer: null, // vigia captura preta (reprodutor de mídia)
  remoteFilm: null, // { peerId, stream } filme recebido, mesmo antes do anúncio
  viewerWatchTimer: null, // vigia vídeo preto no espectador (iPhone)
  viewerBlackSince: 0,
  viewerNudgedAt: 0,
  viewerAttempts: 0, // degraus de recuperação já tentados neste preto
  viewerLastActionAt: 0,
  viewerBlackStreak: 0, // segundos seguidos de quadro preto amostrado
  viewerLastDecoded: null, // framesDecoded da última leitura do vigia
  sourceBlack: false, // fonte preta anunciada por quem transmite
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
    state.localMuted.delete(peerId);
    if (state.muteMenuPeerId === peerId) state.muteMenuPeerId = null;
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
    send({ ...hello, sessionId: sessionId(), build: document.documentElement.dataset.design || '' });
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
      state.serverBuild = msg.build || '';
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
      if (state.stream && !isStreamer()) startViewerWatch();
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
      for (const peerId of [...state.localMuted]) {
        if (!now.has(peerId)) state.localMuted.delete(peerId);
      }
      renderPeople();
      for (const peer of msg.peers) applyVoiceMute(peer.id);
      renderStage();
      // Entrou mais um espectador: sem teto automático (paridade
      // LOGE); a calibração reabre no degrau atual e o fps decide.
      if (isStreamer()
        && state.quality.setViewers(Math.max(1, state.peers.length - 1))) {
        mesh.applyStep(state.quality.step);
        renderQualityInfo();
      }
      break;
    }

    case 'room-mute': {
      // Quem transmite mutou/desmutou alguém na sala inteira. Se sou
      // eu, meu mic desliga de verdade; desmutar não religa sozinho,
      // eu toco no mic quando quiser falar.
      const target = peerById(msg.peerId);
      if (target) target.roomMuted = Boolean(msg.muted);
      if (msg.peerId === state.selfId) {
        if (msg.muted) {
          mic.mute();
          toast('Quem transmite mutou seu microfone na sala.');
        } else {
          toast('Você foi desmutado na sala. Toca no mic para falar.');
        }
      } else if (target) {
        systemChat(msg.muted
          ? `${target.name} foi mutado na sala por quem transmite`
          : `${target.name} foi desmutado na sala`);
      }
      applyVoiceMute(msg.peerId);
      renderPeople();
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
      // O vídeo pode ter chegado antes deste aviso: reanexa o que
      // já está guardado em vez de esperar um ontrack que não volta
      // (troca de faixa no mesmo sender não dispara ontrack de novo).
      if (!isStreamer() && state.remoteFilm?.peerId === msg.streamerId) {
        attachFilmStream(state.remoteFilm.peerId, state.remoteFilm.stream);
      } else if (!isStreamer()) {
        // Anúncio sem faixa ainda: o vigia nasce agora, não só no
        // ontrack — se a negociação travar, ele empurra sozinho
        // em vez de esperar uma faixa que nunca chega.
        state.viewerAttempts = 0;
        state.viewerBlackSince = 0;
        startViewerWatch();
      }
      renderPeople();
      renderStage();
      recordSessionOnce();
      break;

    case 'stream-stopped':
      state.sourceBlack = false;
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

    case 'refresh-video':
      // Um espectador está preto e pediu quadro-chave novo: sender
      // de vídeo novo só para ele, sem tocar no áudio nem nos outros.
      if (isStreamer() && mesh.refreshVideo(msg.from)) {
        mesh.applyStep(state.quality.step).catch(() => {});
      }
      break;

    case 'source-black':
      state.sourceBlack = Boolean(msg.black);
      if (!isStreamer() && state.sourceBlack) {
        toast('A imagem está preta na fonte, no notebook de quem transmite — não é o seu aparelho.');
      }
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
// Mutar pessoa: "para mim" silencia só neste aparelho (o <audio> da
// voz dela); "na sala" só quem transmite, o servidor avisa todos e o
// aparelho dela desliga o próprio mic. Filme nunca é afetado: a voz
// de cada pessoa é um elemento separado do palco.
const peerById = (peerId) => state.peers.find((p) => p.id === peerId);
const roomMutedPeer = (peerId) => Boolean(peerById(peerId)?.roomMuted);
const mutedForMe = (peerId) => state.localMuted.has(peerId) || roomMutedPeer(peerId);
const selfRoomMuted = () => roomMutedPeer(state.selfId);

function applyVoiceMute(peerId) {
  const audio = document.querySelector(`audio[data-voice="${peerId}"]`);
  if (audio) audio.muted = mutedForMe(peerId);
  if (mutedForMe(peerId)) state.speaking.delete(peerId);
}

function toggleLocalMute(peer) {
  if (state.localMuted.has(peer.id)) {
    state.localMuted.delete(peer.id);
    toast(`Você voltou a ouvir ${peer.name}.`);
  } else {
    state.localMuted.add(peer.id);
    toast(`${peer.name} mutado para você. Os outros continuam ouvindo.`);
  }
  applyVoiceMute(peer.id);
  renderPeople();
}

function toggleRoomMute(peer) {
  if (!isStreamer()) return;
  const muted = !peer.roomMuted;
  send({ type: 'mute-peer', to: peer.id, muted });
  toast(muted
    ? `${peer.name} mutado na sala inteira.`
    : `${peer.name} desmutado na sala.`);
}

function renderPeople() {
  const list = $('people');
  list.innerHTML = '';
  $('people-count').textContent = `(${state.peers.length})`;
  for (const peer of state.peers) {
    const li = document.createElement('li');
    li.dataset.peerId = peer.id;
    const localMuted = state.localMuted.has(peer.id);
    const roomMuted = Boolean(peer.roomMuted);
    if (state.speaking.has(peer.id) && !localMuted && !roomMuted) li.classList.add('speaking');
    if (localMuted || roomMuted) li.classList.add('muted-peer');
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
    if (roomMuted) {
      const tag = document.createElement('span');
      tag.className = 'tag tag-muted-room';
      tag.textContent = 'mutado na sala';
      li.appendChild(tag);
    } else if (localMuted) {
      const tag = document.createElement('span');
      tag.className = 'tag tag-muted-local';
      tag.textContent = 'mutado p/ você';
      li.appendChild(tag);
    }
    if (peer.micOn && !roomMuted) {
      const mic = document.createElement('span');
      mic.className = 'mic';
      mic.title = 'Microfone ligado';
      mic.textContent = state.speaking.has(peer.id) && !localMuted ? '🔊' : '🎙️';
      li.appendChild(mic);
    }
    // Mutar outra pessoa: toque abre as opções. Quem não transmite
    // só tem "para mim" (um toque muta/desmuta direto); quem
    // transmite escolhe entre "para mim" e "na sala inteira".
    if (peer.id !== state.selfId) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mute-peer-btn';
      const anyMuted = localMuted || roomMuted;
      btn.textContent = anyMuted ? '🔇 Desmutar' : '🔇 Mutar';
      btn.setAttribute('aria-pressed', String(anyMuted));
      btn.setAttribute('aria-label', `${anyMuted ? 'Desmutar' : 'Mutar'} ${peer.name}`);
      btn.addEventListener('click', () => {
        if (!isStreamer()) { toggleLocalMute(peer); return; }
        state.muteMenuPeerId = state.muteMenuPeerId === peer.id ? null : peer.id;
        renderPeople();
      });
      li.appendChild(btn);
    }
    list.appendChild(li);

    if (peer.id !== state.selfId && isStreamer() && state.muteMenuPeerId === peer.id) {
      const menu = document.createElement('li');
      menu.className = 'mute-menu';
      const localBtn = document.createElement('button');
      localBtn.type = 'button';
      localBtn.className = 'mute-option';
      localBtn.textContent = localMuted ? `Desmutar ${peer.name} para mim` : `Mutar ${peer.name} para mim`;
      localBtn.addEventListener('click', () => toggleLocalMute(peer));
      const roomBtn = document.createElement('button');
      roomBtn.type = 'button';
      roomBtn.className = 'mute-option mute-option-room';
      roomBtn.textContent = roomMuted ? `Desmutar ${peer.name} na sala` : `Mutar ${peer.name} na sala inteira`;
      roomBtn.addEventListener('click', () => toggleRoomMute(peer));
      menu.append(localBtn, roomBtn);
      list.appendChild(menu);
    }
  }
}

// ------------------------------------------------------------ palco
const video = $('stage-video');
// Sem controles nativos nunca: o iOS desenha um play gigante sobre
// vídeo vazio/pausado, e quem assiste não pausa nada. Os controles
// do player são os nossos, só para quem transmite arquivo/link.
video.controls = false;
video.removeAttribute('controls');


// Versão velha presa na sala (print 22:05: preto + 540p depois do
// deploy): dizer com clareza de quem é a sessão antiga, em vez de
// parecer que a correção não funcionou.
function renderVersionNote() {
  const note = $('version-note');
  if (!note) return;
  const mine = document.documentElement.dataset.design || '';
  let text = '';
  if (state.serverBuild && mine && state.serverBuild !== mine) {
    text = 'Este aparelho está numa versão antiga do HAVEN. Recarrega a página para atualizar.';
  } else if (someoneStreaming() && !isStreamer()) {
    const streamer = state.peers.find((p) => p.id === state.streamerId);
    if (streamer && streamer.build !== mine) {
      text = `${streamer.name} está transmitindo de uma versão antiga do HAVEN. Recarregar lá e transmitir de novo resolve a tela preta e a qualidade travada.`;
    }
  }
  note.textContent = text;
  note.hidden = !text;
}

function renderStage() {
  const streaming = someoneStreaming();
  const mine = isStreamer();

  // Papel explícito na tela: o CSS usa isto para cada papel ver só
  // os próprios controles (transmitindo / espectador / palco livre).
  $('room').dataset.role = !streaming ? 'livre' : mine ? 'transmitindo' : 'espectador';
  renderVersionNote();

  video.hidden = !streaming; // sem transmissão, sem elemento p/ o iOS enfeitar
  $('stage-empty').hidden = streaming;
  $('controls').hidden = !streaming;
  $('source-actions').hidden = streaming;

  if (!streaming) {
    $('stage-empty-text').textContent = 'Ninguém transmitindo ainda.';
    $('quality-info').hidden = true;
    $('stream-info').textContent = '';
    $('quality-panel').hidden = true;
    $('audio-panel').hidden = true;
    applyDisplayMode();
    return;
  }

  const streamer = state.peers.find((p) => p.id === state.streamerId);
  const title = state.stream?.title ? ` · ${state.stream.title}` : '';
  $('stream-info').innerHTML = mine
    ? `<strong>Você está transmitindo</strong>${title}`
    : `<strong>${streamer?.name ?? 'Alguém'}</strong> está transmitindo${title}`;

  // Controles da transmissão: só para quem transmite. Os do player
  // (play/pausa, ±10s, barra, tempo) só em arquivo/link — captura
  // de tela/guia não ganha botão, lá manda o reprodutor de origem.
  const playerControls = canControlPlayback({ isStreamer: mine, source: state.localSource });
  $('btn-stop').hidden = !mine;
  $('seek-wrap').hidden = !playerControls;
  $('quality-panel').hidden = !mine;
  $('audio-panel').hidden = !playerControls;
  applyDisplayMode();
  renderPlayback();
  showControls();
}

// Ícone do play/pausa segue o estado REAL do vídeo, não o último
// clique: pausa por outro caminho (fim do filme, sistema) troca o
// ícone igual, pelos eventos do elemento.
function renderPlayPause() {
  const paused = video.paused || video.ended;
  $('play-pause-icon').setAttribute('href', paused ? '#ico-play' : '#ico-pause');
  $('btn-play-pause').title = paused ? 'Tocar' : 'Pausar';
  $('btn-play-pause').setAttribute('aria-label', paused ? 'Tocar' : 'Pausar');
}

function renderPlayback() {
  renderPlayPause();
  const playing = state.playback?.playing ?? true;
  if (state.playback?.duration > 0) {
    const elapsed = playing ? (Date.now() - state.playback.at) / 1000 : 0;
    const time = Math.min(state.playback.time + elapsed, state.playback.duration);
    if (document.activeElement !== $('seek')) {
      $('seek').value = String(Math.round((time / state.playback.duration) * 1000));
    }
    $('time-label').textContent =
      `${formatPlaybackTime(time)} / ${formatPlaybackTime(state.playback.duration)}`;
  } else {
    $('time-label').textContent = '';
  }
}
setInterval(() => { if (someoneStreaming()) renderPlayback(); }, 1000);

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

// -------------------------------------------------- exibição (espectador)
// Ajustar mostra o quadro inteiro. Preencher dá zoom até cortar as
// barras pretas gravadas no quadro (filme 2.39:1 na guia 16:9) e
// preencher a tela do iPhone. É só CSS no aparelho de quem assiste.
function applyDisplayMode() {
  const mine = isStreamer();
  const filling = !mine && someoneStreaming() && state.displayMode === 'preencher';
  const button = $('btn-display');
  button.hidden = mine || !someoneStreaming();
  button.textContent = state.displayMode === 'preencher' ? 'Ajustar' : 'Preencher';
  button.title = state.displayMode === 'preencher'
    ? 'Mostrar o quadro inteiro, com as barras'
    : 'Preencher a tela cortando as barras pretas';
  button.setAttribute('aria-pressed', String(state.displayMode === 'preencher'));
  $('btn-zoom-out').hidden = !filling;
  $('btn-zoom-in').hidden = !filling;

  if (!filling) {
    video.style.transform = '';
    stopBarDetection();
    return;
  }
  const stage = $('stage');
  const bars = state.displayBars ?? assumedBars(video.videoWidth, video.videoHeight);
  const result = fillTransform({
    stageWidth: stage.clientWidth,
    stageHeight: stage.clientHeight,
    videoWidth: video.videoWidth,
    videoHeight: video.videoHeight,
    bars,
    adjust: state.displayZoom,
  });
  video.style.transform = result?.css ?? '';
  startBarDetection();
}

// Amostra as bordas do vídeo recebido num canvas pequeno para achar
// as barras de verdade (cada filme tem a sua). Barato: 160×90, 1×/s,
// só enquanto o modo Preencher está ligado no espectador.
function sampleBars() {
  if (!video.videoWidth || video.readyState < 2) return;
  try {
    const canvas = sampleBars.canvas ??= document.createElement('canvas');
    canvas.width = 160;
    canvas.height = Math.max(8, Math.round(160 * video.videoHeight / video.videoWidth));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    state.displaySamples.push(detectBars(data, canvas.width, canvas.height));
    if (state.displaySamples.length > 10) state.displaySamples.shift();
    if (state.displaySamples.length >= 3) {
      const merged = mergeBarSamples(state.displaySamples);
      const changed = JSON.stringify(merged) !== JSON.stringify(state.displayBars);
      state.displayBars = merged;
      if (changed) applyDisplayMode();
    }
  } catch {
    // Canvas bloqueado: fica o zoom assumido 2.39:1, com ajuste +/-.
    stopBarDetection();
  }
}

function startBarDetection() {
  const streamId = state.stream?.streamId ?? null;
  if (state.displayStreamId !== streamId) {
    state.displayStreamId = streamId;
    state.displaySamples = [];
    state.displayBars = null;
  }
  if (state.displayTimer) return;
  state.displayTimer = setInterval(sampleBars, 1000);
  sampleBars();
}

function stopBarDetection() {
  clearInterval(state.displayTimer);
  state.displayTimer = null;
}

$('btn-display').addEventListener('click', () => {
  state.displayMode = state.displayMode === 'preencher' ? 'ajustar' : 'preencher';
  localStorage.setItem('haven.displayMode', state.displayMode);
  applyDisplayMode();
  showControls();
  if (state.displayMode === 'preencher' && !state.displayToastShown) {
    state.displayToastShown = true;
    toast('Preenchendo a tela. Se a legenda ficar cortada, toca em Ajustar.');
  }
});
for (const [id, delta] of [['btn-zoom-out', -0.03], ['btn-zoom-in', 0.03]]) {
  $(id).addEventListener('click', () => {
    state.displayZoom = Math.min(1.15, Math.max(0.9,
      Math.round((state.displayZoom + delta) * 100) / 100));
    localStorage.setItem('haven.displayZoom', String(state.displayZoom));
    applyDisplayMode();
    showControls();
  });
}
// Girar o iPhone, entrar/sair da tela cheia ou o quadro mudar de
// tamanho recalcula o zoom na hora.
window.addEventListener('resize', () => { updateImmersiveRotation(); applyDisplayMode(); });
window.addEventListener('orientationchange', () => setTimeout(() => { updateImmersiveRotation(); applyDisplayMode(); }, 60));
video.addEventListener('resize', applyDisplayMode);
video.addEventListener('loadedmetadata', applyDisplayMode);

// ------------------------------------------------------------ transmitir
async function startStreaming(source, stream, title) {
  // Som do filme sem processamento de voz (ver audio.js): trilha,
  // efeitos e fundo inteiros, não só as vozes.
  for (const track of stream.getAudioTracks()) tuneFilmAudioTrack(track);
  // Paridade com o LOGE, que entregava imagem ótima neste cenário:
  // contentHint 'motion' (o padrão "Movimento" dele). 'detail' +
  // maintain-resolution forçava o codificador a segurar pixel a
  // qualquer custo no notebook fraco e a imagem chegava lavada;
  // quem decide o degrau é a trava, medindo o fps real.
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

  // Como no LOGE: toda transmissão calibra do topo (1080p30) e
  // desce rápido só com prova de sufoco, sem teto por espectador.
  // Nascer em 864p e cair para 720p com 2 iPhones era o borrão.
  // Exceção: trava manual escolhida por quem transmite é ordem
  // dele e sobrevive ao começo — apagar no reset tirava a rota de
  // fuga de nascer já no degrau que o notebook aguenta.
  if (!state.quality.manual) state.quality.reset(0);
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
  stopScreenGuards();
  mesh.setLocalStream(null);
  for (const track of state.localStream?.getTracks() ?? []) track.stop();
  state.localStream = null;
  state.localSource = null;
  if (state.objectUrl) { URL.revokeObjectURL(state.objectUrl); state.objectUrl = null; }
  video.removeAttribute('src');
  video.srcObject = null;
  state.streamerId = null;
  state.stream = null;
  state.filmAudio?.stop();
  state.filmAudio = null;
  state.fileRef = null;
  state.fileTracks = null;
  state.audioMode = 'native';
  $('audio-panel').hidden = true;
  renderPeople();
  renderStage();
}

$('btn-stop').addEventListener('click', stopStreaming);

// ------------------------------------------- tela do reprodutor/eco
// Dois problemas do compartilhamento de janela/tela inteira:
// 1) Reprodutor de mídia (VLC, reprodutor do Windows) com aceleração
//    de hardware desenha numa superfície que a captura de JANELA não
//    enxerga: quem assiste recebe tela preta. Compartilhar a TELA
//    INTEIRA costuma enxergar; se nem assim, "Transmitir um arquivo"
//    pula o reprodutor e é o caminho leve no notebook fraco.
// 2) Áudio de janela não existe no navegador: ao compartilhar tela
//    inteira/janela, o som capturado é o do SISTEMA inteiro —
//    incluindo a voz da sala saindo nas caixas do notebook, que
//    volta para todo mundo em eco. Não dá para separar o filme das
//    vozes dentro dessa mistura; o que dá é abaixar a faixa
//    transmitida enquanto alguém da sala fala (a voz segue limpa
//    pela faixa de voz separada) e voltar ao volume cheio depois.
//    Na guia (Disney+ etc.) o áudio é só da guia: nada disso entra.
function stopScreenGuards() {
  clearInterval(state.blackWatchTimer);
  state.blackWatchTimer = null;
  const guard = state.systemAudioGuard;
  if (guard) {
    clearInterval(guard.timer);
    try { guard.source.disconnect(); } catch { /* já desconectado */ }
    try { guard.original.stop(); } catch { /* já parado */ }
    guard.ctx.close().catch(() => {});
    state.systemAudioGuard = null;
  }
}

function guardSystemAudio(stream) {
  const track = stream.getAudioTracks()[0];
  if (!track) return false;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 48000 });
    const source = ctx.createMediaStreamSource(new MediaStream([track]));
    const gain = ctx.createGain();
    const dest = ctx.createMediaStreamDestination();
    source.connect(gain);
    gain.connect(dest);
    const processed = dest.stream.getAudioTracks()[0];
    stream.removeTrack(track);
    stream.addTrack(processed);
    let ducked = false;
    const timer = setInterval(() => {
      // Alguém (que não eu) falando na sala: a voz dela está dentro
      // do som do sistema capturado. Abaixa a transmissão até ela
      // parar; a conversa segue pela faixa de voz, sem eco.
      const someoneTalking = [...state.speaking].some((id) => id !== state.selfId);
      if (someoneTalking === ducked) return;
      ducked = someoneTalking;
      gain.gain.setTargetAtTime(ducked ? 0.03 : 1, ctx.currentTime, ducked ? 0.03 : 0.3);
    }, 140);
    state.systemAudioGuard = { ctx, source, gain, original: track, timer };
    return true;
  } catch {
    return false; // sem processamento: segue a faixa original
  }
}

function watchBlackCapture(stream, surface) {
  clearInterval(state.blackWatchTimer);
  let streak = 0;
  let warned = false;
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 36;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  // Vigia a transmissão INTEIRA, não só o começo: a captura pode
  // ficar preta no meio (trocar de guia, reprodutor em tela cheia,
  // proteção do streaming) e antes o vigia já tinha parado de
  // olhar — a sala ficava preta sem ninguém avisar. Avisa uma vez
  // por episódio de preto, anuncia para a sala, e quando a imagem
  // volta anuncia também, para o aviso não ficar mentindo.
  state.blackWatchTimer = setInterval(() => {
    if (state.localStream !== stream || !isStreamer()) {
      clearInterval(state.blackWatchTimer);
      state.blackWatchTimer = null;
      return;
    }
    if (!video.videoWidth || video.readyState < 2) return;
    let black = false;
    try {
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      black = isBlackFrame(data);
    } catch {
      black = false; // canvas bloqueado: não inventa diagnóstico
    }
    streak = black ? streak + 1 : 0;
    if (streak >= 4 && !warned) {
      warned = true;
      send({ type: 'source-black', black: true });
      toast(surface === 'window'
        ? 'A janela do reprodutor está vindo preta para a sala. Compartilha a tela inteira, ou usa "Transmitir um arquivo".'
        : 'A captura está vindo preta para a sala. Se for reprodutor de mídia, usa "Transmitir um arquivo" — é direto e mais leve.');
    } else if (!black && warned) {
      warned = false;
      send({ type: 'source-black', black: false });
      toast('A imagem voltou na captura.');
    }
  }, 1000);
}

$('share-screen').addEventListener('click', async () => {
  try {
    // Captura a guia em 1080p: era o teto escondido da imagem.
    // Pedindo 1280×720, o streaming entregava rendition 720p (ou
    // menos) e nenhum bitrate recuperava o detalhe que nunca veio.
    // Capturar maior e deixar o codificador reduzir para o degrau
    // (864p/720p) entrega imagem mais nítida que capturar já no
    // degrau — a redução acontece com todos os pixels da fonte.
    // Captura como no LOGE: 1080p ideal sem teto rígido, 30 fps
    // ideal/máximo (filme a 24 continua vindo a 24 da fonte).
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        width: { ideal: 1920 }, height: { ideal: 1080 },
        frameRate: { ideal: 30, max: 30 },
        displaySurface: 'browser',
      },
      audio: FILM_AUDIO_CONSTRAINTS,
      // Deixa trocar a superfície sem recomeçar (janela preta ->
      // tela inteira no botão do navegador) e oferece o som do
      // sistema ao compartilhar a tela do reprodutor de mídia.
      surfaceSwitching: 'include',
      selfBrowserSurface: 'exclude',
      monitorTypeSurfaces: 'include',
      systemAudio: 'include',
    });
    video.srcObject = stream;
    video.muted = true; // prévia sem eco; o áudio vai para quem assiste
    await video.play().catch(() => {});
    const surface = stream.getVideoTracks()[0]?.getSettings?.().displaySurface;
    if (!stream.getAudioTracks().length) {
      toast('A captura veio sem som. Compartilha de novo marcando o áudio da guia/tela.');
    } else if (surface && surface !== 'browser' && guardSystemAudio(stream)) {
      // Tela inteira/janela: o som é o do sistema, com a voz da
      // sala dentro. A guarda abaixa a transmissão quando alguém
      // fala, para a voz não voltar em eco (ver guardSystemAudio).
      toast('Som da tela inteira: o filme abaixa sozinho quando alguém falar, para a voz não voltar em eco.');
    }
    await startStreaming('screen', stream, 'Guia / tela');
    watchBlackCapture(stream, surface);
  } catch {
    toast('Não consegui capturar a guia. Se o streaming tiver proteção, o navegador pode entregar a guia preta.');
  }
});

// -------------------------------------------------- áudio do arquivo
// As faixas são lidas do próprio contêiner (container.js): MKV dual
// audio mostra inglês e PT-BR com codec, mesmo quando o Brave não
// expõe o seletor. PT-BR nasce selecionado. Se a faixa não toca no
// navegador (AC3/DTS) ou não é a padrão, o HAVEN decodifica só esse
// áudio em trechos sincronizados (filmaudio.js) — sem converter o
// filme fora, sem recodificar o vídeo. Fora isso, caminho nativo.
function renderAudioPanel(tracks, selected, note = '') {
  const select = $('audio-track-select');
  select.innerHTML = '';
  tracks.forEach((track, index) => {
    const option = document.createElement('option');
    option.value = String(index);
    option.textContent = trackLabel(track, index);
    select.appendChild(option);
  });
  select.value = String(selected);
  select.dataset.current = String(selected);
  select.disabled = tracks.length < 2;
  $('audio-track-label').hidden = tracks.length === 0;
  $('audio-note').textContent = note;
  $('audio-panel').hidden = false;
}

function audioNoteFor(tracks, selected) {
  if (tracks.length && !tracks.some(isPortuguese)) return SELECTOR_NOTES.noPortuguese;
  if (state.audioMode === 'decoded') return SELECTOR_NOTES.decoded;
  if (tracks.length === 1) return SELECTOR_NOTES.single;
  return '';
}

function filmAudioStatus(status, percent) {
  const note = $('audio-note');
  if (status === 'loading') {
    note.textContent = percent
      ? `Preparando o áudio em português… baixando o decodificador (${percent}%, só na primeira vez).`
      : 'Preparando o áudio em português…';
  } else if (status === 'preparing') {
    note.textContent = 'Preparando o áudio em português…';
  } else if (status === 'recovering') {
    // Recuperação automática do áudio decodificado: ele volta
    // sozinho em segundos, sem encerrar a transmissão.
    note.textContent = 'O áudio falhou um instante — recuperando sozinho, sem encerrar a transmissão.';
  } else if (status === 'ready') {
    note.textContent = SELECTOR_NOTES.decoded;
  } else if (status === 'error') {
    note.textContent = 'Não consegui decodificar essa faixa aqui. O vídeo segue, mas o som pode ficar na faixa padrão.';
    toast('O áudio em português falhou aqui — o vídeo segue transmitindo.');
  }
}

/** Troca a faixa de áudio do fluxo transmitido, sem renegociar sala. */
function swapFilmAudioTrack(track) {
  const stream = state.localStream;
  if (!stream) return;
  for (const old of stream.getAudioTracks()) stream.removeTrack(old);
  if (track) {
    tuneFilmAudioTrack(track);
    stream.addTrack(track);
  }
  // Antes do anúncio da transmissão, só monta o fluxo: publicar na
  // malha agora faria o espectador confundir o filme com voz.
  if (state.stream) mesh.setLocalStream(stream);
}

/**
 * Liga a faixa escolhida: nativa quando o navegador dá conta,
 * decodificada pelo HAVEN quando não dá (AC3/DTS, PT-BR fora do
 * padrão no MKV). Retorna o modo que ficou valendo.
 */
async function applyAudioTrack(selected, capturedAudio = 1) {
  const tracks = state.fileTracks ?? [];
  const nativeTracks = video.audioTracks ? [...video.audioTracks] : [];
  const decoded = needsDecodedAudio(tracks, selected, {
    nativeExposed: nativeTracks.length > 1,
    capturedAudio,
  });
  if (!decoded) {
    state.filmAudio?.detach();
    state.audioMode = 'native';
    video.muted = state.filmMuted;
    if (nativeTracks.length) selectTrack(nativeTracks, selected);
    if (state.localStream && state.localSource === 'file') {
      const captured = video.captureStream ? video.captureStream(24) : video.mozCaptureStream(24);
      swapFilmAudioTrack(captured.getAudioTracks()[0] ?? null);
    }
    return 'native';
  }
  video.muted = true; // faixa padrão cala; quem fala é a decodificada
  if (!state.filmAudio) {
    state.filmAudio = new FilmAudioEngine({
      video,
      onStatus: filmAudioStatus,
      // Contexto de áudio recriado na recuperação: faixa nova para
      // quem assiste, sem derrubar sala nem vídeo.
      onStream: (stream) => {
        if (state.audioMode === 'decoded' && state.localStream) {
          swapFilmAudioTrack(stream.getAudioTracks()[0]);
        }
      },
    });
  }
  const engine = state.filmAudio;
  const wasDecoded = state.audioMode === 'decoded';
  state.audioMode = 'decoded';
  if (wasDecoded && engine.file === state.fileRef) {
    await engine.setTrack(tracks[selected].audioIndex);
  } else {
    const audioStream = await engine.prepare(state.fileRef, tracks[selected].audioIndex);
    if (state.localStream) swapFilmAudioTrack(audioStream.getAudioTracks()[0]);
    engine.start();
  }
  engine.setLocalVolume($('volume').value / 100, state.filmMuted);
  return 'decoded';
}

// Link direto: sem arquivo para ler, vale o seletor nativo de sempre.
function setupAudioTrackSelector(capturedAudioTracks) {
  const tracks = video.audioTracks ? [...video.audioTracks] : [];
  const mode = selectorState(tracks, capturedAudioTracks);
  if (mode === 'tracks' || mode === 'single') {
    const chosen = selectTrack(tracks, preferredTrackIndex(tracks));
    renderAudioPanel(tracks, chosen, mode === 'single' ? SELECTOR_NOTES.single : '');
  } else {
    renderAudioPanel([], 0, SELECTOR_NOTES[mode]);
  }
  return mode;
}

$('audio-track-select').addEventListener('change', async () => {
  if (!isStreamer() || state.localSource === 'screen') return;
  const selected = Number($('audio-track-select').value);
  const select = $('audio-track-select');
  const previous = select.dataset.current ?? String(selected);
  select.disabled = true;
  try {
    if (state.localSource === 'file' && state.fileTracks?.length) {
      await applyAudioTrack(selected);
      $('audio-note').textContent = audioNoteFor(state.fileTracks, selected);
    } else {
      const tracks = video.audioTracks ? [...video.audioTracks] : [];
      selectTrack(tracks, selected);
    }
    select.dataset.current = String(selected);
    toast('Faixa de áudio trocada — quem assiste já ouve a nova.');
  } catch {
    select.value = previous; // não finge que trocou
    filmAudioStatus('error');
  } finally {
    select.disabled = (state.fileTracks?.length ?? 2) < 2;
  }
});

$('share-file').addEventListener('click', () => $('file-input').click());
$('file-input').addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  try {
    state.fileRef = file;
    state.audioMode = 'native';
    // Lê as faixas do contêiner antes de tocar: é daqui que sai o
    // PT-BR pré-selecionado, mesmo no MKV que o Brave não expõe.
    const probe = await probeFileTracks(file).catch(() => null);
    state.fileTracks = probe?.audioTracks ?? null;
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = URL.createObjectURL(file);
    video.srcObject = null;
    video.src = state.objectUrl;
    video.muted = false;
    state.filmMuted = false;
    await video.play();
    // Legenda embutida em português, se houver, ligada na prévia.
    for (const track of video.textTracks ?? []) {
      track.mode = /^pt/i.test(track.language || '') ? 'showing' : 'disabled';
    }
    // captureStream(24): sem o teto, captura na taxa da tela (60)
    // e o codificador descarta quadro à toa no notebook fraco.
    const stream = video.captureStream ? video.captureStream(24) : video.mozCaptureStream(24);
    const tracks = state.fileTracks ?? [];
    if (tracks.length) {
      const selected = preferredTrackIndex(tracks);
      renderAudioPanel(tracks, selected, '');
      const nativeTracks = video.audioTracks ? [...video.audioTracks] : [];
      const decoded = needsDecodedAudio(tracks, selected, {
        nativeExposed: nativeTracks.length > 1,
        capturedAudio: stream.getAudioTracks().length,
      });
      if (decoded) {
        // Prepara o áudio PT-BR antes de anunciar a transmissão:
        // ninguém entra ouvindo a faixa errada ou o mudo.
        video.pause();
        state.localStream = stream;
        state.localSource = 'file';
        let decodeFailed = false;
        try {
          await applyAudioTrack(selected, stream.getAudioTracks().length);
        } catch {
          decodeFailed = true;
          state.audioMode = 'native';
          video.muted = false;
        }
        await startStreaming('file', stream, file.name);
        await video.play().catch(() => {});
        if (decodeFailed) filmAudioStatus('error');
        else $('audio-note').textContent = audioNoteFor(tracks, selected);
      } else {
        if (nativeTracks.length) selectTrack(nativeTracks, selected);
        await startStreaming('file', stream, file.name);
        $('audio-note').textContent = audioNoteFor(tracks, selected);
      }
    } else {
      await startStreaming('file', stream, file.name);
      setupAudioTrackSelector(stream.getAudioTracks().length);
    }
    broadcastState('play');
  } catch {
    $('audio-panel').hidden = true;
    toast('Não consegui tocar esse arquivo aqui. Tenta um MP4 comum (H.264 + AAC).');
  }
});

$('share-link').addEventListener('click', async () => {
  const url = prompt('Cola o link direto do vídeo (MP4):');
  if (!url) return;
  try {
    state.fileRef = null;
    state.fileTracks = null;
    state.audioMode = 'native';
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

// Controles essenciais do player de arquivo/link. Tudo passa pelo
// próprio elemento de vídeo — é o mesmo caminho de sempre: o motor
// de áudio PT-BR escuta pause/playing/seeking/seeked do elemento,
// então pausar pausa o áudio junto, retomar retoma sincronizado e
// ±10s/barra invalidam o trecho antigo sem áudio órfão (21/12).
const playerControlsOn = () =>
  canControlPlayback({ isStreamer: isStreamer(), source: state.localSource });

function seekTo(time) {
  video.currentTime = time;
  broadcastState('seek');
  renderPlayback();
  showControls();
}

$('btn-play-pause').addEventListener('click', async () => {
  if (!playerControlsOn()) return;
  if (video.paused || video.ended) {
    if (video.ended) video.currentTime = 0; // filme acabou: recomeça
    await video.play().catch(() => {});
  } else {
    video.pause();
  }
  renderPlayPause();
  showControls();
});
$('btn-back10').addEventListener('click', () => {
  if (!playerControlsOn()) return;
  seekTo(clampSeekTime(video.currentTime, -10, video.duration));
});
$('btn-forward10').addEventListener('click', () => {
  if (!playerControlsOn()) return;
  seekTo(clampSeekTime(video.currentTime, 10, video.duration));
});
$('seek').addEventListener('change', () => {
  if (!playerControlsOn() || !Number.isFinite(video.duration)) return;
  seekTo(($('seek').value / 1000) * video.duration);
});
// Pausa/play por qualquer caminho (botão, fim do filme, sistema):
// ícone e sala acompanham o estado real do elemento.
for (const event of ['play', 'pause', 'ended']) {
  video.addEventListener(event, () => {
    renderPlayPause();
    if (playerControlsOn()) broadcastState(video.paused ? 'pause' : 'play');
  });
}

// Volume e mudo: do próprio aparelho, para todo mundo. No modo
// decodificado, o elemento fica mudo (faixa padrão) e quem manda no
// som local é o ganho do motor — sem calar quem assiste.
function applyLocalVolume(fromSlider = false) {
  const volume = $('volume').value / 100;
  if (fromSlider) state.filmMuted = volume === 0;
  video.volume = volume;
  if (state.audioMode === 'decoded' && isStreamer()) {
    video.muted = true;
    state.filmAudio?.setLocalVolume(volume, state.filmMuted);
  } else if (isStreamer() && state.localSource === 'screen') {
    video.muted = true; // prévia da guia sem eco
  } else {
    video.muted = state.filmMuted;
  }
  $('btn-mute').textContent = state.filmMuted ? '🔇' : '🔊';
}
$('volume').addEventListener('input', () => applyLocalVolume(true));
$('btn-mute').addEventListener('click', () => {
  state.filmMuted = !state.filmMuted;
  applyLocalVolume();
});

// ------------------------------------------------------------ tela cheia
// Tocar em tela cheia já vira para paisagem sozinho, sem girar o
// iPhone na mão. Onde o navegador permite, tela cheia nativa +
// trava de orientação. No iOS (sem fullscreen de elemento nem
// trava), o modo imersivo do LOGE: palco fixo girado 90° por CSS
// quando o aparelho está em retrato e o vídeo é paisagem — o filme
// preenche a tela deitado mesmo com a rotação travada. Se a pessoa
// girar o aparelho de verdade, o giro CSS sai sozinho. Sair volta
// ao normal. Vale para quem assiste e para quem transmite no
// celular; os controles somem sozinhos como sempre.
function updateImmersiveRotation() {
  const stage = $('stage');
  const portrait = window.innerHeight > window.innerWidth;
  const landscapeVideo = !video.videoWidth || video.videoWidth >= video.videoHeight;
  const smallScreen = Math.min(window.innerWidth, window.innerHeight) <= 860;
  stage.classList.toggle('immersive-rotated',
    stage.classList.contains('immersive') && portrait && landscapeVideo && smallScreen
    && !document.fullscreenElement);
}

$('btn-fullscreen').addEventListener('click', async () => {
  const stage = $('stage');
  if (stage.classList.contains('immersive')) return exitImmersive();
  if (document.fullscreenElement) return document.exitFullscreen().catch(() => {});

  stage.classList.add('immersive');
  updateImmersiveRotation();
  applyDisplayMode();
  showControls();
  try {
    await stage.requestFullscreen?.();
    await screen.orientation?.lock?.('landscape').catch(() => {});
  } catch { /* imersivo girado já resolve no iPhone */ }
  updateImmersiveRotation();
  applyDisplayMode();
});

function exitImmersive() {
  $('stage').classList.remove('immersive', 'immersive-rotated');
  applyDisplayMode();
  $('controls').classList.remove('idle');
  screen.orientation?.unlock?.();
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && $('stage').classList.contains('immersive')
      && matchMedia('(pointer: fine)').matches) {
    $('stage').classList.remove('immersive', 'immersive-rotated');
  }
  updateImmersiveRotation();
  applyDisplayMode();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('stage').classList.contains('immersive')) exitImmersive();
});

// ------------------------------------------------------------ receber
// Faixa de VÍDEO remota é sempre o filme — voz é só áudio. Antes o
// palco só aceitava o fluxo se o anúncio da transmissão já tivesse
// chegado (streamId batendo); na corrida entre a oferta WebRTC e o
// aviso do servidor, o vídeo era tratado como voz, nunca entrava no
// palco e o iPhone ficava preto com o áudio da sala funcionando.
function attachFilmStream(peerId, stream) {
  state.remoteFilm = { peerId, stream };
  if (isStreamer()) return;
  if (video.srcObject !== stream) video.srcObject = stream;
  video.playsInline = true;
  // Nasce mudo para o iOS deixar tocar; desmuta assim que o play
  // pega (quem entrou na sala já tocou na tela).
  video.muted = true;
  video.play()
    .then(() => {
      video.muted = state.filmMuted;
      // Desmutar sem gesto pode pausar no iOS: se pausou, volta
      // mudo tocando e oferece o gesto mínimo de liberar o som,
      // em vez de preto e sem som depois de recomeçar.
      if (!state.filmMuted && video.paused) {
        video.muted = true;
        video.play().catch(() => {});
        $('btn-unlock-audio').hidden = false;
      }
    })
    .catch(() => { video.muted = true; video.play().catch(() => {}); });
  renderStage();
  startViewerWatch();
}

function handleRemoteStream(peerId, stream, track) {
  const isFilm = track?.kind === 'video'
    || stream.getVideoTracks().length > 0
    || (state.stream && stream.id === state.stream.streamId)
    || state.remoteFilm?.stream === stream;
  if (isFilm) {
    // Garante as duas faixas no mesmo fluxo do palco: no Safari o
    // áudio do filme pode chegar num ontrack separado do vídeo.
    const known = state.remoteFilm?.peerId === peerId ? state.remoteFilm.stream : null;
    if (known && known !== stream) {
      for (const t of stream.getTracks()) {
        if (!known.getTracks().some((k) => k.id === t.id)) known.addTrack(t);
      }
      attachFilmStream(peerId, known);
    } else {
      attachFilmStream(peerId, stream);
    }
    if (track) {
      track.onunmute = () => { if (!isStreamer()) video.play().catch(() => {}); };
      // Faixa que morre no meio (parar/recomeçar do outro lado):
      // o vigia percebe e recupera, sem esperar ontrack novo.
      track.onended = () => { if (!isStreamer()) startViewerWatch(); };
    }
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
  // Pessoa mutada para mim (ou na sala) continua tocando em
  // silêncio: desmutar é instantâneo e o filme não é afetado.
  audio.muted = mutedForMe(peerId);
  if (audio.srcObject !== stream) audio.srcObject = stream;
  // Interrupção do iOS (ligar o mic, trocar de app, chamada) pode
  // pausar a voz remota sem evento de faixa: ao pausar com a sala
  // visível, tenta tocar de novo; se o navegador exigir gesto, o
  // botão "Liberar som da voz" aparece em vez de silêncio mudo.
  audio.onpause = () => {
    if (document.visibilityState === 'visible' && audio.srcObject) {
      playVoiceAudio(audio);
    }
  };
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
    attempt.then(() => {
      // Só esconde o botão se NENHUMA voz continua pausada: uma
      // voz tocando não pode esconder a outra bloqueada.
      const anyPaused = [...document.querySelectorAll('audio[data-voice]')]
        .some((a) => a.srcObject && a.paused);
      $('btn-unlock-audio').hidden = !anyPaused;
    }).catch(() => {
      $('btn-unlock-audio').hidden = false;
    });
  }
}

/** Destrava todo o som da sala num gesto do usuário (iOS). */
function unlockAudio() {
  resumeAudioContext();
  document.querySelectorAll('audio[data-voice]').forEach(playVoiceAudio);
  if (video.srcObject && !isStreamer()) {
    // Gesto mínimo p/ o iOS liberar o som: só desmuta quem não
    // mutou o próprio aparelho, sem botão de pausa sobre o filme.
    video.muted = state.filmMuted;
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
    // Quem está mutado para mim não acende como falando nem faz a
    // guarda anti-eco abaixar o filme: a voz dela não sai aqui.
    const talking = rms > 0.018 && !mutedForMe(peerId);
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
  state.remoteFilm = null;
  stopViewerWatch();
  $('quality-info').hidden = true;
}

// Vigia do espectador: transmissão ativa mas palco preto no iPhone
// se recupera sozinho, sem desistir. Preto tem três caras e o vigia
// enxerga as três:
// 1) nenhum quadro decodificado (videoWidth 0, faixa muda/ausente);
// 2) quadro decodificado mas PRETO amostrado no elemento, com
//    framesDecoded quase parado — assinatura do filme pausado cujo
//    quadro-chave este aparelho perdeu: o codificador manda ~1
//    quadro/s e nenhum quadro-chave novo, então o preto não se
//    cura sozinho esperando. Cena escura de verdade decodifica
//    24 quadros/s e não dispara; quadro pausado visível não é preto
//    amostrado e também não dispara — pausado tem que mostrar o
//    quadro parado do filme, nunca preto;
// 3) faixa de áudio do filme muda/morta com o vídeo de pé.
// Escada: reanexar o fluxo (acorda o decoder do Safari), pedir
// quadro-chave novo a quem transmite (sender de vídeo novo só para
// este aparelho) + ICE restart, e repetir alternando a cada ~8s
// enquanto estiver preto. Preto nunca é estado final.
function sampleStageBlack() {
  if (!video.videoWidth || video.readyState < 2) return null;
  try {
    const canvas = sampleStageBlack.canvas ??= document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 36;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return isBlackFrame(data);
  } catch {
    return null; // canvas bloqueado: não inventa diagnóstico
  }
}

function startViewerWatch() {
  if (state.viewerWatchTimer) return;
  state.viewerWatchTimer = setInterval(async () => {
    if (isStreamer() || !someoneStreaming()) {
      stopViewerWatch();
      return;
    }
    const stream = state.remoteFilm?.stream ?? null;
    const track = stream?.getVideoTracks()[0] ?? null;
    const audioTrack = stream?.getAudioTracks()[0] ?? null;
    const hasFrame = Boolean(stream) && video.videoWidth > 0
      && video.readyState >= 2 && !video.paused;
    const trackOk = Boolean(track) && !track.muted && !track.ended
      && (!audioTrack || (!audioTrack.muted && !audioTrack.ended));

    // Quadro preto amostrado + decodificação quase parada. Com o
    // filme andando, mesmo cena escura decodifica dezenas de
    // quadros por segundo; pausado/preto travado, ~0-1.
    let blackStuck = false;
    if (hasFrame && trackOk) {
      const black = sampleStageBlack();
      const peerId = state.remoteFilm?.peerId ?? state.streamerId;
      const stats = peerId ? await mesh.readReceiveStats(peerId).catch(() => null) : null;
      const decoded = stats?.framesDecoded ?? null;
      const decodedDelta = decoded !== null && state.viewerLastDecoded !== null
        ? decoded - state.viewerLastDecoded
        : null;
      if (decoded !== null) state.viewerLastDecoded = decoded;
      if (black && (decodedDelta === null || decodedDelta <= 2)) {
        state.viewerBlackStreak += 1;
      } else {
        state.viewerBlackStreak = 0;
      }
      blackStuck = state.viewerBlackStreak >= 3;
    } else {
      state.viewerBlackStreak = 0;
      state.viewerLastDecoded = null;
    }

    const healthy = hasFrame && trackOk && !blackStuck;
    if (healthy) {
      state.viewerBlackSince = 0;
      state.viewerAttempts = 0;
      return;
    }
    // Fonte preta anunciada: quem tem que agir é quem transmite;
    // renegociar daqui não conserta captura morta.
    if (state.sourceBlack && hasFrame) return;
    const now = Date.now();
    if (!state.viewerBlackSince) { state.viewerBlackSince = now; return; }
    const blackFor = now - state.viewerBlackSince;
    const sinceAction = now - state.viewerLastActionAt;
    // Degraus: 3s reanexa, 7s pede quadro-chave + renegocia,
    // depois alterna a cada 8s sem limite de tentativas.
    const due = state.viewerAttempts === 0 ? blackFor >= 3000
      : state.viewerAttempts === 1 ? blackFor >= 7000
        : sinceAction >= 8000;
    if (!due) return;
    state.viewerAttempts += 1;
    state.viewerLastActionAt = now;
    state.viewerBlackStreak = 0;
    state.viewerLastDecoded = null;
    const refresh = state.viewerAttempts % 2 === 0 || !stream;
    if (refresh) {
      // Quadro-chave novo de quem transmite (o que cura o preto do
      // filme pausado) e ICE restart como empurrão extra.
      send({ type: 'refresh-video' });
      state.viewerNudgedAt = now;
      const peerId = state.remoteFilm?.peerId ?? state.streamerId;
      if (peerId) mesh.nudgePeer(peerId);
      if (state.viewerAttempts === 2) toast('O vídeo não chegou aqui — pedindo a imagem de novo…');
    } else if (stream) {
      // Reanexar o mesmo fluxo acorda o decoder do Safari.
      if (video.srcObject === stream) video.srcObject = null;
      video.srcObject = stream;
      video.muted = true;
      video.play()
        .then(() => { video.muted = state.filmMuted; })
        .catch(() => {});
    }
  }, 1000);
}

function stopViewerWatch() {
  clearInterval(state.viewerWatchTimer);
  state.viewerWatchTimer = null;
  state.viewerBlackSince = 0;
  state.viewerAttempts = 0;
  state.viewerLastActionAt = 0;
  state.viewerBlackStreak = 0;
  state.viewerLastDecoded = null;
}

// Voltar do segundo plano no iPhone pausa o elemento: retoma sozinho.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || isStreamer()) return;
  if (state.remoteFilm && someoneStreaming()) {
    if (video.srcObject !== state.remoteFilm.stream) {
      video.srcObject = state.remoteFilm.stream;
    }
    video.play().catch(() => {});
    startViewerWatch();
  }
});

// ------------------------------------------------------------ qualidade
const qualitySelect = $('quality-select');
STEPS.forEach((step, index) => {
  const option = document.createElement('option');
  option.value = String(index);
  option.textContent = `Travar em ${step.label}`;
  qualitySelect.appendChild(option);
});

qualitySelect.addEventListener('change', async () => {
  // A trava escolhida aqui sobrevive ao parar/recomeçar
  // (startStreaming preserva manual): quem sabe que o notebook
  // não aguenta o topo trava o degrau uma vez e recomeça nele.
  if (qualitySelect.value === 'auto') state.quality.setAuto();
  else state.quality.setManual(Number(qualitySelect.value));
  if (isStreamer()) await mesh.applyStep(state.quality.step);
  renderQualityInfo();
});

$('quality-recalibrate').addEventListener('click', async () => {
  if (!isStreamer()) return;
  state.quality.reset(0); // recalibra do topo, como no LOGE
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
    return track ? (!track.enabled || track.muted) : false;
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
    if (reading.first) { renderQualityInfo(); return; }
    const paused = sourcePaused();
    // Cena parada: fonte entregando quase nada e nenhuma limitação.
    // O codificador pula quadro porque não há quadro novo — isso não
    // é travamento e não pode derrubar a calibração (foi o que travou
    // o filme em 540p com ele pausado).
    // Fps codificado quase zero com a fonte de pé é quadro parado
    // (filme pausado na guia entrega o mesmo quadro; o codificador
    // pula os repetidos), não importa o sourceFps da captura.
    const still = !paused && reading.fps < 4;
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
/** Motivo da falha do mic em português, com o caminho de volta. */
function micErrorMessage(error) {
  switch (error?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Microfone bloqueado neste aparelho. Libera a permissão do microfone para este site nos ajustes do navegador e toca de novo.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'Nenhum microfone encontrado neste aparelho. Confere o aparelho de entrada e toca de novo.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'O microfone está ocupado por outro app. Fecha o outro app e toca de novo.';
    case 'TimeoutError':
      return 'O microfone não respondeu. Toca de novo para tentar outra vez.';
    case 'NotSupportedError':
      return 'Este navegador não libera o microfone aqui. Abre o HAVEN no Safari/Chrome atualizado, pelo endereço https.';
    default:
      return 'Não consegui ligar o microfone. Toca de novo para tentar outra vez.';
  }
}

function micBlockedLabel(error) {
  switch (error?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return '🎙️ Microfone bloqueado — tocar para tentar de novo';
    case 'TimeoutError':
      return '🎙️ Microfone não respondeu — tocar para tentar de novo';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return '🎙️ Nenhum microfone encontrado — tocar para tentar de novo';
    case 'NotReadableError':
    case 'TrackStartError':
      return '🎙️ Microfone ocupado — tocar para tentar de novo';
    default:
      return '🎙️ Microfone não ligou — tocar para tentar de novo';
  }
}

const mic = new MicController({
  acquire: async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      const error = new Error('getUserMedia indisponível');
      error.name = 'NotSupportedError';
      throw error;
    }
    // Captura de voz com tratamento; se o Safari recusar as
    // constraints completas, tenta só o tratamento e depois o
    // áudio simples — recusar constraint não pode virar botão que
    // não liga. Permissão negada não adianta repetir: sobe o erro.
    const attempts = [
      VOICE_AUDIO_CONSTRAINTS,
      { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      true,
    ];
    let lastError = null;
    for (const audio of attempts) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio });
        for (const track of stream.getAudioTracks()) tuneVoiceAudioTrack(track);
        return stream;
      } catch (error) {
        lastError = error;
        if (['NotAllowedError', 'SecurityError', 'NotFoundError', 'DevicesNotFoundError']
          .includes(error?.name)) throw error;
      }
    }
    throw lastError;
  },
  onStream: (stream) => {
    state.micStream = stream;
    mesh.setVoiceStream(stream); // replaceTrack nos pares, sem renegociar
    if (stream && state.selfId) startLevelMeter(state.selfId, stream);
  },
  onState: (status, _stream, error) => {
    state.micStatus = status;
    state.micError = error ?? null;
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
    on: '🎙️ Microfone ligado',
    restoring: '⏳ Restaurando microfone… — tocar para cancelar',
    blocked: micBlockedLabel(state.micError),
    off: '🔇 Ligar microfone',
  };
  button.textContent = labels[state.micStatus] ?? labels.off;
  button.classList.toggle('on', state.micStatus === 'on' || state.micStatus === 'restoring');
  button.classList.toggle('blocked', state.micStatus === 'blocked');
  button.setAttribute('aria-pressed', String(mic.wantMic));
}

$('btn-mic').addEventListener('click', async () => {
  unlockAudio();
  if (selfRoomMuted() && !mic.wantMic) {
    toast('Você está mutado na sala por quem transmite.');
    return;
  }
  const wasOff = !mic.wantMic || mic.status === 'blocked';
  const ok = await mic.toggle();
  if (ok) {
    // Ligar o mic troca a sessão de áudio do iPhone e pode pausar
    // a voz dos outros: destrava tudo de novo, no mesmo gesto.
    unlockAudio();
  } else if (wasOff && mic.status === 'blocked') {
    toast(micErrorMessage(mic.lastError));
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
