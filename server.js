// HAVEN — servidor único: arquivos estáticos + salas por WebSocket.
//
// Decisões de nascimento (aprendidas no LOGE):
// 1. Só quem está transmitindo controla a transmissão. Isso é reforçado AQUI,
//    no servidor: comando de controle vindo de outro aparelho é ignorado,
//    mesmo que a interface seja adulterada.
// 2. O servidor não toca no vídeo. A mídia vai direto entre os aparelhos
//    (WebRTC); aqui só passam presença, chat, reações e sinalização.
// 3. Salas temporárias vivem em memória. Salas fixas moram no Supabase
//    (haven_rooms) e são reconhecidas aqui pela leitura pública do código,
//    então sobrevivem a deploy/restart sem segredo no servidor.
// 4. Sala PERMANENTE mora neste registro do servidor: nunca encerra,
//    nunca some da lista e entra sempre pelo mesmo código, mesmo para
//    quem já saiu e mesmo após restart/deploy/banco fora do ar.

import express from 'express';
import { WebSocketServer } from 'ws';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
// Chave publishable: pública por design; a segurança vem do RLS.
// Sobrescrevível só para teste local (banco falso); em produção é o projeto real.
const SUPABASE_URL = process.env.HAVEN_SUPABASE_URL || 'https://wfndayncybtgfmcixtqg.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_iY6y_K20wqKWyQUx1HcVVg_gR5XtIeT';

// Sala permanente restaurada a pedido do Iego (26/12/2026): a SUUJBY
// tinha encerrado e sumido; agora ela fica sempre lá.
const PERMANENT_ROOMS = [{ code: 'SUUJBY', name: 'Filminho' }];
const permanentRoom = (code) => PERMANENT_ROOMS.find((r) => r.code === code) || null;

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  // A página precisa de câmera/microfone/tela só para ela mesma.
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), display-capture=(self), fullscreen=(self)');
  next();
});
const BUILD = 'haven-app-v5';
app.get('/healthz', (req, res) => res.json({ ok: true, app: 'haven', build: BUILD }));

const publicDir = path.join(__dirname, 'public');
const sendPage = (res, file) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(publicDir, file));
};

// Navegação em páginas separadas, como ele gostava no LOGE:
// home (perfil, criar/entrar) em / e sala exclusiva em /sala/CODIGO.
// Link antigo ?sala=CODIGO redireciona para o endereço novo.
app.get('/', (req, res) => {
  const legacy = String(req.query.sala ?? '').trim().toUpperCase();
  if (/^[A-Z0-9]{4,12}$/.test(legacy)) return res.redirect(302, `/sala/${legacy}`);
  return sendPage(res, 'index.html');
});
app.get('/sala/:code', (req, res) => sendPage(res, 'room.html'));
app.get('/sala', (req, res) => res.redirect(302, '/'));

// Criar/conferir sala pela home antes de navegar para a página da sala.
app.post('/api/rooms', (req, res) => {
  const room = createRoom();
  res.status(201).json({ room: room.code });
});
app.get('/api/permanent-rooms', (req, res) => {
  res.json({ rooms: PERMANENT_ROOMS.map((r) => ({ ...r, permanent: true })) });
});
app.get('/api/rooms/:code', async (req, res) => {
  const code = String(req.params.code ?? '').trim().toUpperCase();
  const permanent = permanentRoom(code);
  const room = rooms.get(code) || permanent || await fixedRoom(code);
  if (!room) {
    return res.status(404).json({
      exists: false,
      message: 'Sala não encontrada. Confere o código — ela pode já ter sido encerrada.',
    });
  }
  return res.json({ exists: true, room: room.code, name: room.name || '', fixed: Boolean(room.fixed || permanent), permanent: Boolean(permanent) });
});

app.use(express.static(publicDir, {
  index: false,
  setHeaders(res, filePath) {
    // HTML sempre fresco: ninguém fica preso numa versão antiga em cache.
    if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
  },
}));
app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ exists: false });
  return sendPage(res, 'index.html');
});

const server = createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });

// ---------------------------------------------------------------- salas
const rooms = new Map(); // código -> { code, peers: Map<id, peer>, streamerId, stream, state }
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sem letras/dígitos confusos

function createRoom(code = newRoomCode(), { fixed = false, name = '', permanent = false } = {}) {
  // Nunca sobrescrever uma sala viva com o mesmo código: quem já está
  // dentro ficaria preso num objeto órfão, invisível para os próximos
  // que entram — a sala partia em grupos que não se viam (21/12/2026).
  const existing = rooms.get(code);
  if (existing) return existing;
  const room = {
    code, peers: new Map(), streamerId: null,
    stream: null, state: null, emptySince: Date.now(),
    fixed: fixed || permanent, permanent, name, poll: null,
  };
  rooms.set(room.code, room);
  return room;
}

// Resolução de sala em voo único por código: depois de um restart a
// sala fixa não está em memória e a primeira entrada consulta o banco.
// Se três aparelhos entrarem ao mesmo tempo nessa janela, todos esperam
// a MESMA resolução e caem na MESMA sala — sem isso, cada um criava a
// sua cópia e cada tela enxergava um par diferente de pessoas.
const roomResolutions = new Map(); // código -> Promise<room|null>
function resolveRoom(code) {
  const live = rooms.get(code);
  if (live) return Promise.resolve(live);
  let pending = roomResolutions.get(code);
  if (!pending) {
    pending = (async () => {
      // Sala fixa sobrevive a restart: reconhece pelo banco e recria
      // a sala em memória com o mesmo código e nome.
      const permanent = permanentRoom(code);
      if (permanent) return createRoom(permanent.code, { permanent: true, name: permanent.name });
      const fixed = await fixedRoom(code);
      if (!fixed) return rooms.get(code) ?? null;
      return createRoom(fixed.code, { fixed: true, name: fixed.name });
    })().finally(() => roomResolutions.delete(code));
    roomResolutions.set(code, pending);
  }
  return pending;
}

// Sala fixa guardada no banco: consulta leve com cache curto, só na
// entrada (nada disso roda durante a transmissão).
const fixedCache = new Map(); // código -> { at, room|null }
async function fixedRoom(code) {
  if (!/^[A-Z0-9]{4,12}$/.test(code)) return null;
  const cached = fixedCache.get(code);
  if (cached && Date.now() - cached.at < 60_000) return cached.room;
  let found = null;
  try {
    const url = `${SUPABASE_URL}/rest/v1/haven_rooms?code=eq.${encodeURIComponent(code)}&select=code,name`;
    const res = await fetch(url, {
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}` },
      signal: AbortSignal.timeout(1500),
    });
    if (res.ok) {
      const rows = await res.json();
      if (rows?.[0]) found = { code: rows[0].code, name: rows[0].name || '', fixed: true };
    }
  } catch { /* sem banco, sala fixa só não é reconhecida agora */ }
  fixedCache.set(code, { at: Date.now(), room: found });
  return found;
}

function newRoomCode() {
  let code;
  do {
    code = Array.from(randomBytes(6), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  } while (rooms.has(code) || permanentRoom(code));
  return code;
}

const cleanText = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const cleanColor = (value) => (/^#[0-9a-f]{6}$/i.test(value ?? '') ? value : '#f5a623');

function publicPeer(peer) {
  return {
    id: peer.id, name: peer.name, color: peer.color, micOn: peer.micOn,
    // Mutado na sala por quem transmite: todos veem o estado, e o
    // aparelho da pessoa desliga o próprio mic ao receber o aviso.
    roomMuted: Boolean(peer.roomMuted),
    avatarStyle: peer.avatarStyle || '', avatarSeed: peer.avatarSeed || '', build: peer.build || '',
    userId: peer.userId || '',
  };
}

const AVATAR_STYLES = new Set([
  'notionists','notionists-neutral','micah','personas','lorelei','lorelei-neutral','dylan','miniavs',
  'adventurer','adventurer-neutral','avataaars','avataaars-neutral','open-peeps','croodles','croodles-neutral','big-smile','big-ears','big-ears-neutral',
  'bottts','bottts-neutral','fun-emoji','pixel-art','pixel-art-neutral','thumbs',
  'shapes','rings','glass','identicon','initials',
]);
const cleanAvatarStyle = (v) => (AVATAR_STYLES.has(v) ? v : '');
const cleanSeed = (v) => (/^[A-Za-z0-9_-]{1,64}$/.test(v ?? '') ? v : '');
const cleanUuid = (v) => (/^[0-9a-f-]{36}$/i.test(v ?? '') ? v : '');

// GIF só de CDN conhecida, https e .gif: nada de URL arbitrária no chat.
function cleanGifUrl(value) {
  try {
    const url = new URL(String(value ?? ''));
    const hostOk = /^(media\d*\.giphy\.com|media\.tenor\.com|c\.tenor\.com)$/.test(url.hostname);
    if (url.protocol === 'https:' && hostOk && url.pathname.endsWith('.gif')) return url.href;
  } catch { /* inválida */ }
  return '';
}

function pollView(room, peerId) {
  if (!room.poll) return null;
  const counts = room.poll.options.map(() => 0);
  for (const vote of room.poll.votes.values()) counts[vote] += 1;
  return {
    id: room.poll.id, question: room.poll.question, options: room.poll.options,
    counts, total: room.poll.votes.size, open: room.poll.open,
    createdBy: room.poll.createdBy, myVote: room.poll.votes.get(peerId) ?? null,
  };
}
function broadcastPoll(room) {
  for (const peer of room.peers.values()) send(peer, { type: 'poll', poll: pollView(room, peer.id) });
}

function send(peer, msg) {
  if (peer.ws.readyState === peer.ws.OPEN) peer.ws.send(JSON.stringify(msg));
}

function broadcast(room, msg, exceptId = null) {
  for (const peer of room.peers.values()) {
    if (peer.id !== exceptId) send(peer, msg);
  }
}

// Transmissão acabou (ou quem transmitia saiu): ninguém fica preso
// mutado na sala sem quem possa desmutar.
function clearRoomMutes(room) {
  for (const peer of room.peers.values()) {
    if (!peer.roomMuted) continue;
    peer.roomMuted = false;
    broadcast(room, { type: 'room-mute', peerId: peer.id, muted: false, by: null });
  }
}

function presence(room) {
  return {
    type: 'presence',
    peers: [...room.peers.values()].map(publicPeer),
    streamerId: room.streamerId,
  };
}

// Limite simples anti-flood por aparelho (chat/reações/controle).
function allowed(peer, bucket, limit, windowMs) {
  const now = Date.now();
  const hits = (peer.rate[bucket] ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= limit) { peer.rate[bucket] = hits; return false; }
  hits.push(now);
  peer.rate[bucket] = hits;
  return true;
}

wss.on('connection', (ws) => {
  const peer = {
    id: randomBytes(8).toString('hex'),
    ws, name: 'Convidado', color: '#f5a623', micOn: false, roomMuted: false, room: null, rate: {},
  };
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;

    // ---- entrada na sala (criar ou entrar com código)
    if (msg.type === 'create' || msg.type === 'join') {
      if (peer.room || peer.joining) return;
      peer.joining = true;
      try {
        peer.name = cleanText(msg.name, 24) || 'Convidado';
        peer.color = cleanColor(msg.color);
        peer.avatarStyle = cleanAvatarStyle(msg.avatarStyle);
        peer.avatarSeed = cleanSeed(msg.avatarSeed);
        peer.userId = cleanUuid(msg.userId);
        // Identidade da aba/aparelho: recarregar ou reconectar com a
        // mesma sessão substitui a presença antiga em vez de duplicar
        // a pessoa na lista (ou deixar um fantasma até o heartbeat).
        peer.sessionId = cleanSeed(msg.sessionId);
        peer.build = cleanSeed(msg.build);

        let room;
        if (msg.type === 'create') {
          room = createRoom();
        } else {
          const code = cleanText(msg.room, 12).toUpperCase();
          room = await resolveRoom(code);
          if (!room) return send(peer, { type: 'error', code: 'room-not-found', message: 'Sala não encontrada. Confere o código.' });
        }

        if (peer.sessionId) {
          for (const other of [...room.peers.values()]) {
            if (other.sessionId !== peer.sessionId) continue;
            // Recarregar a página não foge do mute da sala.
            if (other.roomMuted) peer.roomMuted = true;
            room.peers.delete(other.id);
            other.room = null; // o close dela não mexe mais na sala
            if (room.streamerId === other.id) {
              room.streamerId = null;
              room.stream = null;
              room.state = null;
              clearRoomMutes(room);
              broadcast(room, { type: 'stream-stopped' });
            }
            try { other.ws.terminate(); } catch { /* já caiu */ }
          }
        }

        peer.room = room;
        room.emptySince = null;
        room.peers.set(peer.id, peer);
        send(peer, {
          type: 'joined',
          build: BUILD,
          selfId: peer.id,
          room: room.code,
          peers: [...room.peers.values()].map(publicPeer),
          streamerId: room.streamerId,
          stream: room.stream,
          state: room.state,
          roomName: room.name || '',
          fixed: Boolean(room.fixed),
          permanent: Boolean(room.permanent),
          poll: pollView(room, peer.id),
        });
        // Presença completa para TODOS, incluindo quem acabou de
        // entrar: a lista autoritativa é uma só e todas as telas
        // convergem para ela a cada entrada/saída/reconexão.
        broadcast(room, presence(room));
        return;
      } finally {
        peer.joining = false;
      }
    }

    const room = peer.room;
    if (!room) return; // tudo abaixo exige estar numa sala
    const isStreamer = room.streamerId === peer.id;

    switch (msg.type) {
      case 'chat': {
        if (!allowed(peer, 'chat', 20, 10_000)) return;
        const text = cleanText(msg.text, 500);
        const gif = cleanGifUrl(msg.gif);
        if (text || gif) {
          broadcast(room, {
            type: 'chat', from: peer.id, name: peer.name, color: peer.color,
            text, gif, at: Date.now(),
          });
        }
        break;
      }

      // Enquete da sala: qualquer pessoa cria e vota; resultado ao vivo.
      // Não mexe na transmissão — quem controla o filme continua sendo
      // só quem transmite.
      case 'poll-create': {
        if (!allowed(peer, 'poll', 5, 60_000)) return;
        const question = cleanText(msg.question, 120);
        const options = (Array.isArray(msg.options) ? msg.options : [])
          .map((o) => cleanText(o, 60)).filter(Boolean).slice(0, 5);
        if (!question || options.length < 2) return;
        room.poll = {
          id: randomBytes(6).toString('hex'), question, options,
          votes: new Map(), open: true, createdBy: peer.id,
        };
        broadcastPoll(room);
        break;
      }
      case 'poll-vote': {
        if (!room.poll?.open) return;
        const option = Number(msg.option);
        if (!Number.isInteger(option) || option < 0 || option >= room.poll.options.length) return;
        room.poll.votes.set(peer.id, option);
        broadcastPoll(room);
        break;
      }
      case 'poll-close': {
        if (!room.poll) return;
        if (room.poll.createdBy !== peer.id && !isStreamer) return;
        room.poll.open = false;
        broadcastPoll(room);
        break;
      }

      case 'reaction': {
        if (!allowed(peer, 'reaction', 30, 10_000)) return;
        const emoji = cleanText(msg.emoji, 8);
        if (emoji) broadcast(room, { type: 'reaction', from: peer.id, emoji });
        break;
      }

      case 'mic-state': {
        // Mutado na sala não religa o mic por fora da interface:
        // o servidor segura o estado até quem transmite desmutar.
        peer.micOn = Boolean(msg.on) && !peer.roomMuted;
        broadcast(room, presence(room));
        break;
      }

      // Mutar uma pessoa para a sala inteira: só quem transmite.
      // O aviso vai para todos; o aparelho da pessoa desliga o
      // próprio mic e os outros silenciam a voz dela localmente.
      // Mutar "para mim" é só no aparelho de quem toca, sem servidor.
      case 'mute-peer': {
        if (!isStreamer) return;
        if (!allowed(peer, 'mute', 30, 10_000)) return;
        const target = room.peers.get(msg.to);
        if (!target || target.id === peer.id) return;
        target.roomMuted = Boolean(msg.muted);
        if (target.roomMuted) target.micOn = false;
        broadcast(room, {
          type: 'room-mute', peerId: target.id, muted: target.roomMuted, by: peer.id,
        });
        broadcast(room, presence(room));
        break;
      }

      // Sinalização WebRTC: o servidor só entrega para o destinatário da sala.
      case 'signal': {
        const target = room.peers.get(msg.to);
        if (target && msg.data && typeof msg.data === 'object') {
          send(target, { type: 'signal', from: peer.id, data: msg.data });
        }
        break;
      }

      // ---- transmissão: um transmissor por vez
      case 'start-stream': {
        if (room.streamerId && !isStreamer) {
          return send(peer, { type: 'error', code: 'stage-busy', message: 'Já tem alguém transmitindo nesta sala.' });
        }
        room.streamerId = peer.id;
        room.stream = {
          source: ['screen', 'file', 'link'].includes(msg.source) ? msg.source : 'screen',
          title: cleanText(msg.title, 80),
          streamId: cleanText(msg.streamId, 80),
        };
        room.state = { playing: true, time: 0, duration: 0, at: Date.now() };
        broadcast(room, { type: 'stream-started', streamerId: peer.id, stream: room.stream });
        broadcast(room, presence(room));
        break;
      }

      case 'stop-stream': {
        if (!isStreamer) return; // só quem transmite encerra a própria transmissão
        room.streamerId = null;
        room.stream = null;
        room.state = null;
        clearRoomMutes(room);
        broadcast(room, { type: 'stream-stopped' });
        broadcast(room, presence(room));
        break;
      }

      // ---- REGRA CENTRAL: controle só do transmissor atual.
      // Pause/play/seek/estado vindos de espectador são ignorados aqui,
      // mesmo forjados fora da interface.
      case 'control': {
        if (!isStreamer) return;
        if (!allowed(peer, 'control', 60, 10_000)) return;
        const action = ['play', 'pause', 'seek', 'state'].includes(msg.action) ? msg.action : 'state';
        room.state = {
          playing: Boolean(msg.playing),
          time: Number.isFinite(msg.time) ? Math.max(0, msg.time) : 0,
          duration: Number.isFinite(msg.duration) ? Math.max(0, msg.duration) : 0,
          at: Date.now(),
        };
        broadcast(room, { type: 'control', action, state: room.state }, peer.id);
        break;
      }

      // Espectador preto pede quadro-chave novo a quem transmite.
      // Não é controle do filme (não pausa, não avança, não muda
      // qualidade): é o aparelho dele dizendo "não consigo abrir o
      // vídeo". Com o filme pausado o codificador quase não manda
      // quadro novo, então sem este pedido o preto era permanente.
      case 'refresh-video': {
        if (!room.streamerId || isStreamer) return;
        if (!allowed(peer, 'refresh-video', 8, 60_000)) return;
        const streamer = room.peers.get(room.streamerId);
        if (streamer) send(streamer, { type: 'refresh-video', from: peer.id });
        break;
      }

      // Fonte preta no notebook (captura morta): só quem transmite
      // anuncia, e a sala fica sabendo que o preto é da fonte, não
      // do aparelho de quem assiste.
      case 'source-black': {
        if (!isStreamer) return;
        if (!allowed(peer, 'source-black', 10, 60_000)) return;
        broadcast(room, { type: 'source-black', black: Boolean(msg.black) }, peer.id);
        break;
      }

      // Qualidade da transmissão também é assunto só do transmissor.
      case 'quality': {
        if (!isStreamer) return;
        if (!allowed(peer, 'quality', 30, 10_000)) return;
        broadcast(room, {
          type: 'quality',
          label: cleanText(msg.label, 40),
          locked: Boolean(msg.locked),
          width: Number(msg.width) || 0,
          height: Number(msg.height) || 0,
          fps: Number(msg.fps) || 0,
          mbps: Number(msg.mbps) || 0,
          paused: Boolean(msg.paused),
          static: Boolean(msg.static),
        }, peer.id);
        break;
      }

      default:
        break;
    }
  });

  ws.on('close', () => {
    const room = peer.room;
    if (!room) return;
    peer.room = null;
    // Só limpa se esta conexão ainda é a presença registrada: uma
    // sessão substituída na reconexão não apaga quem tomou o lugar.
    if (room.peers.get(peer.id) !== peer) return;
    room.peers.delete(peer.id);
    if (room.streamerId === peer.id) {
      room.streamerId = null;
      room.stream = null;
      room.state = null;
      clearRoomMutes(room);
      broadcast(room, { type: 'stream-stopped' });
    }
    if (room.peers.size === 0) {
      // Folga para recarregar a página da sala e voltar para a mesma:
      // sala vazia só some depois de alguns minutos sem ninguém.
      room.emptySince = Date.now();
    } else broadcast(room, presence(room));
  });
});

// Derruba conexões mortas (celular que sumiu sem fechar o socket).
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30_000);
wss.on('close', () => clearInterval(heartbeat));

// Limpa salas vazias esquecidas da memória. Sala fixa continua no banco
// e é reconhecida de novo na próxima entrada, mesmo após restart.
const roomCleanup = setInterval(() => {
  const cutoff = Date.now() - 5 * 60_000;
  for (const [code, room] of rooms) {
    if (!room.permanent && room.peers.size === 0 && room.emptySince && room.emptySince < cutoff) {
      rooms.delete(code);
    }
  }
}, 30_000);
wss.on('close', () => clearInterval(roomCleanup));

server.listen(PORT, () => console.log(`HAVEN no ar na porta ${PORT}`));
