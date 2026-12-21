import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import WebSocket from 'ws';

// Regressão do bug de 21/12/2026: três aparelhos entraram ao mesmo
// tempo numa sala fixa logo depois de um restart, cada um criou a sua
// cópia da sala e cada tela enxergava um par diferente de pessoas.
// O banco falso demora de propósito para abrir a janela da corrida.
const PORT = 3228;
const DB_PORT = 3229;
let server;
let db;

before(async () => {
  db = createServer((req, res) => {
    setTimeout(() => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify([{ code: 'FIXA42', name: 'Filminho' }]));
    }, 250);
  });
  await new Promise((r) => db.listen(DB_PORT, '127.0.0.1', r));

  server = spawn('node', ['server.js'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: {
      ...process.env, PORT: String(PORT),
      HAVEN_SUPABASE_URL: `http://127.0.0.1:${DB_PORT}`,
    },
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

after(() => { server?.kill(); db?.close(); });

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
    ws, inbox, name,
    send: (msg) => ws.send(JSON.stringify(msg)),
    join: () => api.send({ type: 'join', room: 'FIXA42', name, color: '#f5a623', sessionId }),
    waitFor(match, timeout = 10000) {
      const index = inbox.findIndex(match);
      if (index >= 0) return Promise.resolve(inbox.splice(index, 1)[0]);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timeout ${name}`)), timeout);
        waiters.push({ match, resolve: (m) => { clearTimeout(timer); resolve(m); } });
      });
    },
    // Última presença recebida com exatamente n pessoas.
    presenceOf: (n) => api.waitFor((m) => m.type === 'presence' && m.peers.length === n),
    open: () => new Promise((resolve) => ws.on('open', resolve)),
    close: () => ws.close(),
  };
  return api;
}

const names = (presence) => presence.peers.map((p) => p.name).sort();

test('3 aparelhos simultâneos na sala fixa convergem para a mesma lista', async () => {
  const projetor = client('Projetor', 'sess-notebook');
  const iego = client('Iego', 'sess-iphone-iego');
  const bruna = client('Bruna', 'sess-iphone-bruna');
  await Promise.all([projetor.open(), iego.open(), bruna.open()]);

  // Todos entram na mesma janela, com a sala ainda fora da memória.
  projetor.join(); iego.join(); bruna.join();

  const [a, b, c] = await Promise.all([
    projetor.presenceOf(3), iego.presenceOf(3), bruna.presenceOf(3),
  ]);
  for (const presence of [a, b, c]) {
    assert.deepEqual(names(presence), ['Bruna', 'Iego', 'Projetor']);
  }
  const ids = a.peers.map((p) => p.id).sort();
  assert.deepEqual(b.peers.map((p) => p.id).sort(), ids);
  assert.deepEqual(c.peers.map((p) => p.id).sort(), ids);

  // Malha: sinalização chega em todos os pares, inclusive
  // espectador ↔ espectador (voz entre os dois iPhones).
  const byName = Object.fromEntries(a.peers.map((p) => [p.name, p.id]));
  iego.send({ type: 'signal', to: byName.Bruna, data: { description: { type: 'offer' } } });
  const signal = await bruna.waitFor((m) => m.type === 'signal');
  assert.equal(signal.from, byName.Iego);
  bruna.send({ type: 'signal', to: byName.Projetor, data: { candidate: {} } });
  await projetor.waitFor((m) => m.type === 'signal');

  // Reconexão da Bruna com a mesma sessão: substitui, não duplica,
  // e ninguém some da lista dos outros.
  projetor.inbox.length = 0; iego.inbox.length = 0;
  const bruna2 = client('Bruna', 'sess-iphone-bruna');
  await bruna2.open();
  bruna2.join();
  const afterReconnect = await projetor.waitFor(
    (m) => m.type === 'presence' && m.peers.length === 3
      && m.peers.filter((p) => p.name === 'Bruna').length === 1
      && !m.peers.some((p) => p.id === byName.Bruna),
  );
  assert.deepEqual(names(afterReconnect), ['Bruna', 'Iego', 'Projetor']);
  await bruna2.presenceOf(3);
  await iego.waitFor((m) => m.type === 'presence' && m.peers.length === 3
    && !m.peers.some((p) => p.id === byName.Bruna));

  // Saída e volta: lista cai para 2 em todos e volta a 3 em todos.
  projetor.inbox.length = 0; iego.inbox.length = 0;
  bruna2.close();
  await Promise.all([projetor.presenceOf(2), iego.presenceOf(2)]);
  projetor.inbox.length = 0; iego.inbox.length = 0;
  const bruna3 = client('Bruna', 'sess-iphone-bruna');
  await bruna3.open();
  bruna3.join();
  const [x, y, z] = await Promise.all([
    projetor.presenceOf(3), iego.presenceOf(3), bruna3.presenceOf(3),
  ]);
  for (const presence of [x, y, z]) {
    assert.deepEqual(names(presence), ['Bruna', 'Iego', 'Projetor']);
  }

  projetor.close(); iego.close(); bruna3.close();
});
