// Mutar pessoa na sala (26/12/2026): "para mim" é só no aparelho
// (cliente); "na sala inteira" só quem transmite, com estado na
// presença para todos e sem religa por fora enquanto mutado.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import WebSocket from 'ws';

const PORT = 3248;
let server;

before(async () => {
  server = spawn('node', ['server.js'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: { ...process.env, PORT: String(PORT) },
    stdio: 'ignore',
  });
  for (let i = 0; i < 50; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/healthz`);
      if (res.ok) return;
    } catch { /* subindo */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('servidor não subiu');
});

after(() => { server?.kill(); });

function client(name, sessionId) {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
  const inbox = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw);
    inbox.push(msg);
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      if (waiters[i].match(msg)) { waiters[i].resolve(msg); waiters.splice(i, 1); }
    }
  });
  const api = {
    ws, inbox,
    send: (msg) => ws.send(JSON.stringify(msg)),
    join: () => api.send({ type: 'join', room: 'SUUJBY', name, color: '#f5a623', sessionId }),
    waitFor(match, timeout = 10000) {
      const index = inbox.findIndex(match);
      if (index >= 0) return Promise.resolve(inbox.splice(index, 1)[0]);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timeout ${name}`)), timeout);
        waiters.push({ match, resolve: (m) => { clearTimeout(timer); resolve(m); } });
      });
    },
    open: () => new Promise((resolve) => ws.on('open', resolve)),
    close: () => ws.close(),
  };
  return api;
}

const peerNamed = (presence, name) => presence.peers.find((p) => p.name === name);

test('só quem transmite muta na sala; estado vai para todos e segura o mic', async () => {
  const iego = client('Iego', 'sess-mute-iego');
  const bruna = client('Bruna', 'sess-mute-bruna');
  const visita = client('Visita', 'sess-mute-visita');
  await Promise.all([iego.open(), bruna.open(), visita.open()]);
  iego.join(); bruna.join(); visita.join();
  const joined = await iego.waitFor((m) => m.type === 'joined');
  await Promise.all([
    bruna.waitFor((m) => m.type === 'joined'),
    visita.waitFor((m) => m.type === 'joined'),
  ]);
  const presence3 = await iego.waitFor((m) => m.type === 'presence' && m.peers.length === 3);
  const brunaId = peerNamed(presence3, 'Bruna').id;
  const visitaId = peerNamed(presence3, 'Visita').id;
  assert.equal(peerNamed(presence3, 'Bruna').roomMuted, false);

  // Bruna liga o mic; sem transmissor, ninguém muta ninguém na sala.
  bruna.send({ type: 'mic-state', on: true });
  await iego.waitFor((m) => m.type === 'presence' && peerNamed(m, 'Bruna')?.micOn);
  visita.send({ type: 'mute-peer', to: brunaId, muted: true });
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(iego.inbox.some((m) => m.type === 'room-mute'), false);

  // Iego transmite e muta a Bruna na sala inteira.
  iego.send({ type: 'start-stream', source: 'screen', title: 'Filme', streamId: 's1' });
  await iego.waitFor((m) => m.type === 'stream-started');
  iego.send({ type: 'mute-peer', to: brunaId, muted: true });
  const notice = await bruna.waitFor((m) => m.type === 'room-mute');
  assert.deepEqual(
    { peerId: notice.peerId, muted: notice.muted, by: notice.by },
    { peerId: brunaId, muted: true, by: joined.selfId },
  );
  const mutedPresence = await visita.waitFor(
    (m) => m.type === 'presence' && peerNamed(m, 'Bruna')?.roomMuted,
  );
  assert.equal(peerNamed(mutedPresence, 'Bruna').micOn, false);

  // Mutada, ela não religa o mic por fora; espectador também não desmuta.
  bruna.send({ type: 'mic-state', on: true });
  visita.send({ type: 'mute-peer', to: brunaId, muted: false });
  await new Promise((r) => setTimeout(r, 250));
  const stillMuted = [...iego.inbox].reverse()
    .find((m) => m.type === 'presence' && m.peers.length === 3);
  assert.equal(peerNamed(stillMuted, 'Bruna').roomMuted, true);
  assert.equal(peerNamed(stillMuted, 'Bruna').micOn, false);

  // Quem transmite não se muta na sala; desmutar libera o mic de novo.
  iego.send({ type: 'mute-peer', to: joined.selfId, muted: true });
  iego.send({ type: 'mute-peer', to: brunaId, muted: false });
  const unnotice = await bruna.waitFor((m) => m.type === 'room-mute' && m.muted === false);
  assert.equal(unnotice.peerId, brunaId);
  bruna.send({ type: 'mic-state', on: true });
  await iego.waitFor((m) => m.type === 'presence' && peerNamed(m, 'Bruna')?.micOn
    && !peerNamed(m, 'Bruna')?.roomMuted);
  assert.equal(visitaId.length > 0, true);

  // Encerrar a transmissão libera quem estava mutado na sala:
  // ninguém fica preso sem quem possa desmutar.
  iego.send({ type: 'mute-peer', to: brunaId, muted: true });
  await bruna.waitFor((m) => m.type === 'room-mute' && m.muted === true);
  iego.send({ type: 'stop-stream' });
  const freed = await bruna.waitFor((m) => m.type === 'room-mute' && m.muted === false);
  assert.equal(freed.peerId, brunaId);

  iego.close(); bruna.close(); visita.close();
});

test('cliente: mutar para mim silencia só a voz da pessoa, nunca o filme', () => {
  const app = readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../public/css/style.css', import.meta.url), 'utf8');
  // Botão em cada outra pessoa, com estado visível e alvo de toque.
  assert.match(app, /mute-peer-btn/);
  assert.match(app, /mutado p\/ você/);
  assert.match(app, /mutado na sala/);
  assert.match(css, /\.mute-peer-btn \{[^}]*min-height: 44px/);
  assert.match(css, /\.mute-option \{[^}]*min-height: 48px/);
  // O mute local cai no <audio> da voz dela; o palco não é tocado.
  assert.match(app, /audio\.muted = mutedForMe\(peerId\)/);
  assert.doesNotMatch(app, /video\.muted = mutedForMe/);
  // Quem transmite tem as duas opções; os outros, só "para mim".
  assert.match(app, /Mutar \$\{peer\.name\} para mim/);
  assert.match(app, /Mutar \$\{peer\.name\} na sala inteira/);
  assert.match(app, /if \(!isStreamer\(\)\) \{ toggleLocalMute\(peer\); return; \}/);
  // Mutado na sala desliga o próprio mic e avisa; desmutar não religa sozinho.
  assert.match(app, /case 'room-mute':/);
  assert.match(app, /Quem transmite mutou seu microfone na sala/);
});
