import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

const PORT = 3217;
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
    inbox,
    send: (msg) => ws.send(JSON.stringify(msg)),
    waitFor(type, timeout = 2000) {
      const index = inbox.findIndex((m) => m.type === type);
      if (index >= 0) return Promise.resolve(inbox.splice(index, 1)[0]);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timeout esperando ${type}`)), timeout);
        waiters.push({ match: (m) => m.type === type, resolve: (m) => { clearTimeout(timer); resolve(m); } });
      });
    },
    async expectSilence(type, ms = 350) {
      const beforeCount = inbox.filter((m) => m.type === type).length;
      await new Promise((r) => setTimeout(r, ms));
      assert.equal(inbox.filter((m) => m.type === type).length, beforeCount, `não devia chegar ${type}`);
    },
    open: () => new Promise((resolve) => ws.on('open', resolve)),
    close: () => ws.close(),
  };
}

test('só quem transmite controla; espectador forjado é ignorado', async () => {
  const host = client();
  const guest = client();
  await Promise.all([host.open(), guest.open()]);

  host.send({ type: 'create', name: 'Iego', color: '#f5a623' });
  const joined = await host.waitFor('joined');
  guest.send({ type: 'join', room: joined.room, name: 'Convidada', color: '#4cc9f0' });
  await guest.waitFor('joined');

  // Espectador tenta transmitir depois que o anfitrião já pegou o palco.
  host.send({ type: 'start-stream', source: 'screen', title: 'Filme', streamId: 's1' });
  await guest.waitFor('stream-started');
  await host.waitFor('stream-started');
  guest.send({ type: 'start-stream', source: 'screen', title: 'Invasão', streamId: 's2' });
  const busy = await guest.waitFor('error');
  assert.equal(busy.code, 'stage-busy');

  // Espectador forja pause/seek/stop/quality: nada pode chegar ao anfitrião.
  guest.send({ type: 'control', action: 'pause', playing: false, time: 10, duration: 100 });
  guest.send({ type: 'quality', label: '540p24', locked: true });
  guest.send({ type: 'stop-stream' });
  await host.expectSilence('control');
  await host.expectSilence('quality');
  await host.expectSilence('stream-stopped');

  // Transmissor pausa: espectador recebe.
  host.send({ type: 'control', action: 'pause', playing: false, time: 42, duration: 3600 });
  const control = await guest.waitFor('control');
  assert.equal(control.action, 'pause');
  assert.equal(control.state.time, 42);

  // Chat e reação de qualquer um funcionam.
  guest.send({ type: 'chat', text: 'brabo' });
  const chat = await host.waitFor('chat');
  assert.equal(chat.text, 'brabo');
  guest.send({ type: 'reaction', emoji: '🍿' });
  await host.waitFor('reaction');

  // Transmissor encerra: palco libera para o próximo.
  host.send({ type: 'stop-stream' });
  await guest.waitFor('stream-stopped');
  guest.send({ type: 'start-stream', source: 'file', title: 'Outro', streamId: 's3' });
  const started = await host.waitFor('stream-started');
  assert.equal(started.stream.title, 'Outro');

  host.close();
  guest.close();
});

test('código de sala inexistente é recusado', async () => {
  const lone = client();
  await lone.open();
  lone.send({ type: 'join', room: 'ZZZZZZ', name: 'X', color: '#ffffff' });
  const error = await lone.waitFor('error');
  assert.equal(error.code, 'room-not-found');
  lone.close();
});

test('home e sala são páginas separadas, com API de criar/conferir', async () => {
  const home = await (await fetch(`http://127.0.0.1:${PORT}/`)).text();
  assert.match(home, /id="create-room"/);
  assert.doesNotMatch(home, /id="stage-video"/);
  assert.doesNotMatch(home, /id="chat-log"/);

  const created = await fetch(`http://127.0.0.1:${PORT}/api/rooms`, { method: 'POST' });
  assert.equal(created.status, 201);
  const { room } = await created.json();
  assert.match(room, /^[A-Z0-9]{6}$/);

  const lookup = await fetch(`http://127.0.0.1:${PORT}/api/rooms/${room}`);
  assert.equal(lookup.status, 200);
  assert.equal((await lookup.json()).exists, true);

  const missing = await fetch(`http://127.0.0.1:${PORT}/api/rooms/ZZZZZZ`);
  assert.equal(missing.status, 404);

  const roomPage = await (await fetch(`http://127.0.0.1:${PORT}/sala/${room}`)).text();
  assert.match(roomPage, /id="stage-video"/);
  assert.match(roomPage, /id="gate"/);
  assert.doesNotMatch(roomPage, /id="create-room"/);

  const legacy = await fetch(`http://127.0.0.1:${PORT}/?sala=${room}`, { redirect: 'manual' });
  assert.equal(legacy.status, 302);
  assert.equal(legacy.headers.get('location'), `/sala/${room}`);
});
