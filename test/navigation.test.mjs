// Navegação pedida pelo Iego (20/12/2026): home separada para perfil e
// seleção, sala exclusiva para a transmissão — formato do LOGE, não
// tudo na mesma página.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const home = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const room = readFileSync(new URL('../public/room.html', import.meta.url), 'utf8');
const homeJs = readFileSync(new URL('../public/js/home.js', import.meta.url), 'utf8');
const roomJs = readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');

test('home é só perfil, criar e entrar — sem palco nem chat', () => {
  for (const id of ['name-input', 'color-row', 'create-room', 'join-room', 'source-choice']) {
    assert.match(home, new RegExp(`id="${id}"`), id);
  }
  for (const id of ['stage-video', 'chat-log', 'controls', 'quality-panel']) {
    assert.doesNotMatch(home, new RegExp(`id="${id}"`), id);
  }
  assert.match(home, /Desenvolvido por <a href="https:\/\/iego\.onrender\.com"/);
});

test('sala é só transmissão — sem criar sala nem home vazando', () => {
  for (const id of ['stage-video', 'chat-log', 'people', 'leave-room', 'copy-code']) {
    assert.match(room, new RegExp(`id="${id}"`), id);
  }
  for (const id of ['create-room', 'join-room', 'room-code-input']) {
    assert.doesNotMatch(room, new RegExp(`id="${id}"`), id);
  }
});

test('fluxo: home navega para /sala/CODIGO e sair volta para a home', () => {
  assert.match(homeJs, /fetch\('\/api\/rooms', \{ method: 'POST' \}\)/);
  assert.match(homeJs, /location\.href = `\/sala\/\$\{room\}`/);
  assert.match(roomJs, /location\.href = '\/'/);
  assert.match(roomJs, /const link = `\$\{location\.origin\}\/sala\/\$\{state\.room\}`/);
});

test('link direto pede perfil se faltar e sala sumida volta para a home', () => {
  assert.match(room, /id="gate"/);
  assert.match(room, /id="room-error"/);
  assert.match(roomJs, /loadProfile\(\)\.name/);
  assert.match(roomJs, /room-not-found/);
  assert.match(roomJs, /showOnly\('room-error'\)/);
});
