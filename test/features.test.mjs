// Pacote de evolução (20/12/2026): enquetes, GIF no chat e as seções
// novas da home — sem tocar no caminho do vídeo nem na regra de controle.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import WebSocket from 'ws';

const PORT = 3218;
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

after(() => server?.kill());

function client() {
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
  return {
    ws,
    send: (msg) => ws.send(JSON.stringify(msg)),
    waitFor(type, timeout = 3000) {
      return this.waitMatch((m) => m.type === type, timeout);
    },
    waitMatch(match, timeout = 3000) {
      const index = inbox.findIndex(match);
      if (index >= 0) return Promise.resolve(inbox.splice(index, 1)[0]);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout esperando mensagem')), timeout);
        waiters.push({ match, resolve: (m) => { clearTimeout(timer); resolve(m); } });
      });
    },
    open: () => new Promise((resolve) => ws.on('open', resolve)),
    close: () => ws.close(),
  };
}

test('enquete: criar, votar, resultado ao vivo e encerrar', async () => {
  const a = client();
  const b = client();
  await Promise.all([a.open(), b.open()]);
  a.send({ type: 'create', name: 'Iego', color: '#f5a623' });
  const joined = await a.waitFor('joined');
  b.send({ type: 'join', room: joined.room, name: 'Monts', color: '#4cc9f0' });
  await b.waitFor('joined');

  a.send({ type: 'poll-create', question: 'Pipoca ou chocolate?', options: ['Pipoca', 'Chocolate'] });
  const created = await b.waitFor('poll');
  assert.equal(created.poll.question, 'Pipoca ou chocolate?');
  assert.deepEqual(created.poll.counts, [0, 0]);

  b.send({ type: 'poll-vote', option: 1 });
  const withVote = await a.waitMatch((m) => m.type === 'poll' && m.poll.total === 1);
  assert.deepEqual(withVote.poll.counts, [0, 1]);

  // Voto fora do intervalo é ignorado; trocar de voto não duplica.
  b.send({ type: 'poll-vote', option: 9 });
  b.send({ type: 'poll-vote', option: 0 });
  const switched = await a.waitMatch(
    (m) => m.type === 'poll' && m.poll.counts[0] === 1 && m.poll.counts[1] === 0);
  assert.deepEqual(switched.poll.counts, [1, 0]);
  assert.equal(switched.poll.total, 1);

  // Quem não criou nem transmite não encerra; o criador encerra.
  b.send({ type: 'poll-close' });
  a.send({ type: 'poll-close' });
  const closed = await b.waitMatch((m) => m.type === 'poll' && !m.poll.open);
  assert.equal(closed.poll.open, false);

  a.close();
  b.close();
});

test('GIF no chat: CDN conhecida passa, URL arbitrária não', async () => {
  const a = client();
  const b = client();
  await Promise.all([a.open(), b.open()]);
  a.send({ type: 'create', name: 'Iego', color: '#f5a623' });
  const joined = await a.waitFor('joined');
  b.send({ type: 'join', room: joined.room, name: 'Monts', color: '#4cc9f0' });
  await b.waitFor('joined');

  a.send({ type: 'chat', text: '', gif: 'https://media.giphy.com/media/pUeXcg80cO8I8/giphy.gif' });
  const gif = await b.waitFor('chat');
  assert.match(gif.gif, /media\.giphy\.com/);

  a.send({ type: 'chat', text: '', gif: 'https://exemplo-malicioso.test/x.gif' });
  a.send({ type: 'chat', text: 'depois' });
  const next = await b.waitMatch((m) => m.type === 'chat' && m.text === 'depois');
  assert.equal(next.text, 'depois');
  assert.equal(next.gif, '');

  a.close();
  b.close();
});

test('home tem conta, salas fixas, amigos, convites e histórico', () => {
  const home = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const id of ['account-card', 'fixed-card', 'friends-card', 'invites-card', 'history-card', 'avatar-grid']) {
    assert.match(home, new RegExp(`id="${id}"`), `home sem #${id}`);
  }
  const room = readFileSync(new URL('../public/room.html', import.meta.url), 'utf8');
  for (const id of ['poll-card', 'gif-picker', 'invite-block']) {
    assert.match(room, new RegExp(`id="${id}"`), `sala sem #${id}`);
  }
  // Nada de segredo no código: só a chave publishable.
  const account = readFileSync(new URL('../public/js/account.js', import.meta.url), 'utf8');
  assert.doesNotMatch(account, /service_role|sb_secret/);
  assert.match(account, /sb_publishable_/);
});
