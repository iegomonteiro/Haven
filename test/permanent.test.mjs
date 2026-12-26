import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

// Sala permanente SUUJBY (26/12/2026): tinha encerrado e sumido.
// Agora entra sempre pelo mesmo código, aparece na lista permanente
// e voltar depois de sair funciona — sem depender do banco.
const PORT = 3238;
let server;

before(async () => {
  server = spawn('node', ['server.js'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: { ...process.env, PORT: String(PORT), HAVEN_SUPABASE_URL: 'http://127.0.0.1:9' },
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

function joinOnce(name) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    const timer = setTimeout(() => reject(new Error(`timeout ${name}`)), 5000);
    ws.on('open', () => ws.send(JSON.stringify({
      type: 'join', room: 'SUUJBY', name, color: '#f5a623', sessionId: `sess-${name}`,
    })));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw);
      if (msg.type === 'joined') { clearTimeout(timer); resolve({ ws, msg }); }
      if (msg.type === 'error') { clearTimeout(timer); reject(new Error(msg.message)); }
    });
    ws.on('error', reject);
  });
}

test('SUUJBY existe como permanente, entra, sai e volta pelo mesmo código', async () => {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/api/permanent-rooms`)).json();
  assert.deepEqual(list.rooms.map((r) => r.code), ['SUUJBY']);
  assert.equal(list.rooms[0].permanent, true);

  const lookup = await fetch(`http://127.0.0.1:${PORT}/api/rooms/SUUJBY`);
  assert.equal(lookup.status, 200);
  const body = await lookup.json();
  assert.equal(body.exists, true);
  assert.equal(body.permanent, true);

  const first = await joinOnce('Iego');
  assert.equal(first.msg.room, 'SUUJBY');
  assert.equal(first.msg.permanent, true);
  first.ws.close();
  await new Promise((r) => setTimeout(r, 200));

  // Quem já saiu volta: a sala não encerrou com a saída.
  const back = await joinOnce('Bruna');
  assert.equal(back.msg.room, 'SUUJBY');
  back.ws.close();

  const still = await fetch(`http://127.0.0.1:${PORT}/api/rooms/SUUJBY`);
  assert.equal(still.status, 200);

  const unknown = await fetch(`http://127.0.0.1:${PORT}/api/rooms/ZZZZZZ`);
  assert.equal(unknown.status, 404);
});
