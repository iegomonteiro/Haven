// HAVEN — servidor único: arquivos estáticos + salas por WebSocket.
//
// Decisões de nascimento (aprendidas no LOGE):
// 1. Só quem está transmitindo controla a transmissão. Isso é reforçado AQUI,
//    no servidor: comando de controle vindo de outro aparelho é ignorado,
//    mesmo que a interface seja adulterada.
// 2. O servidor não toca no vídeo. A mídia vai direto entre os aparelhos
//    (WebRTC); aqui só passam presença, chat, reações e sinalização.
// 3. Salas vivem em memória e somem quando esvaziam. Contas e salas fixas
//    persistentes são uma etapa futura, fora da v1.

import express from 'express';
import { WebSocketServer } from 'ws';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  // A página precisa de câmera/microfone/tela só para ela mesma.
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), display-capture=(self), fullscreen=(self)');
  next();
});
app.get('/healthz', (req, res) => res.json({ ok: true, app: 'haven' }));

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
app.get('/api/rooms/:code', (req, res) => {
  const code = String(req.params.code ?? '').trim().toUpperCase();
  const room = rooms.get(code);
  if (!room) {
    return res.status(404).json({
      exists: false,
      message: 'Sala não encontrada. Confere o código — ela pode já ter sido encerrada.',
    });
  }
  return res.json({ exists: true, room: room.code });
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

function createRoom() {
  const room = {
    code: newRoomCode(), peers: new Map(), streamerId: null,
    stream: null, state: null, emptySince: Date.now(),
  };
  rooms.set(room.code, room);
  return room;
}

function newRoomCode() {
  let code;
  do {
    code = Array.from(randomBytes(6), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  } while (rooms.has(code));
  return code;
}

const cleanText = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const cleanColor = (value) => (/^#[0-9a-f]{6}$/i.test(value ?? '') ? value : '#f5a623');

function publicPeer(peer) {
  return { id: peer.id, name: peer.name, color: peer.color, micOn: peer.micOn };
}

function send(peer, msg) {
  if (peer.ws.readyState === peer.ws.OPEN) peer.ws.send(JSON.stringify(msg));
}

function broadcast(room, msg, exceptId = null) {
  for (const peer of room.peers.values()) {
    if (peer.id !== exceptId) send(peer, msg);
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
    ws, name: 'Convidado', color: '#f5a623', micOn: false, room: null, rate: {},
  };
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;

    // ---- entrada na sala (criar ou entrar com código)
    if (msg.type === 'create' || msg.type === 'join') {
      if (peer.room) return;
      peer.name = cleanText(msg.name, 24) || 'Convidado';
      peer.color = cleanColor(msg.color);

      let room;
      if (msg.type === 'create') {
        room = createRoom();
      } else {
        room = rooms.get(cleanText(msg.room, 12).toUpperCase());
        if (!room) return send(peer, { type: 'error', code: 'room-not-found', message: 'Sala não encontrada. Confere o código.' });
      }

      peer.room = room;
      room.emptySince = null;
      room.peers.set(peer.id, peer);
      send(peer, {
        type: 'joined',
        selfId: peer.id,
        room: room.code,
        peers: [...room.peers.values()].map(publicPeer),
        streamerId: room.streamerId,
        stream: room.stream,
        state: room.state,
      });
      broadcast(room, presence(room), peer.id);
      return;
    }

    const room = peer.room;
    if (!room) return; // tudo abaixo exige estar numa sala
    const isStreamer = room.streamerId === peer.id;

    switch (msg.type) {
      case 'chat': {
        if (!allowed(peer, 'chat', 20, 10_000)) return;
        const text = cleanText(msg.text, 500);
        if (text) broadcast(room, { type: 'chat', from: peer.id, name: peer.name, color: peer.color, text, at: Date.now() });
        break;
      }

      case 'reaction': {
        if (!allowed(peer, 'reaction', 30, 10_000)) return;
        const emoji = cleanText(msg.emoji, 8);
        if (emoji) broadcast(room, { type: 'reaction', from: peer.id, emoji });
        break;
      }

      case 'mic-state': {
        peer.micOn = Boolean(msg.on);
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
    room.peers.delete(peer.id);
    if (room.streamerId === peer.id) {
      room.streamerId = null;
      room.stream = null;
      room.state = null;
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

// Limpa salas vazias esquecidas (criadas e nunca ocupadas, ou esvaziadas).
const roomCleanup = setInterval(() => {
  const cutoff = Date.now() - 5 * 60_000;
  for (const [code, room] of rooms) {
    if (room.peers.size === 0 && room.emptySince && room.emptySince < cutoff) {
      rooms.delete(code);
    }
  }
}, 30_000);
wss.on('close', () => clearInterval(roomCleanup));

server.listen(PORT, () => console.log(`HAVEN no ar na porta ${PORT}`));
