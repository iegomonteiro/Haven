// HAVEN — página home: perfil, criar sala ou entrar com código.
// A sala é outra página (/sala/CODIGO); aqui nada de transmissão.

import { initProfileForm } from './profile.js';

const $ = (id) => document.getElementById(id);
const profile = initProfileForm();

// Fonte preferida para quando criar a sala: fica salva no aparelho e a
// sala já destaca essa opção no palco livre.
const sourceChoice = $('source-choice');
let chosenSource = localStorage.getItem('haven.source') || 'screen';
function renderSourceChoice() {
  for (const button of sourceChoice.children) {
    button.setAttribute('aria-checked', String(button.dataset.source === chosenSource));
  }
}
sourceChoice.addEventListener('click', (event) => {
  const button = event.target.closest('[data-source]');
  if (!button) return;
  chosenSource = button.dataset.source;
  localStorage.setItem('haven.source', chosenSource);
  renderSourceChoice();
});
renderSourceChoice();

function homeError(text) {
  const el = $('home-error');
  el.textContent = text;
  el.hidden = !text;
}

function requireName() {
  const identity = profile.identity();
  if (!identity.name) {
    homeError('Coloca teu nome para entrar — é assim que a turma te vê na sala.');
    profile.focusName();
    return null;
  }
  homeError('');
  return identity;
}

function setBusy(busy) {
  $('create-room').disabled = busy;
  $('join-room').disabled = busy;
}

$('create-room').addEventListener('click', async () => {
  if (!requireName()) return;
  setBusy(true);
  try {
    const res = await fetch('/api/rooms', { method: 'POST' });
    if (!res.ok) throw new Error('create failed');
    const { room } = await res.json();
    location.href = `/sala/${room}`;
  } catch {
    setBusy(false);
    homeError('Não consegui criar a sala agora. Tenta de novo em instantes.');
  }
});

async function joinRoom() {
  if (!requireName()) return;
  const room = $('room-code-input').value.trim().toUpperCase();
  if (room.length < 4) return homeError('Digita o código da sala para entrar.');
  setBusy(true);
  try {
    const res = await fetch(`/api/rooms/${encodeURIComponent(room)}`);
    if (res.status === 404) {
      setBusy(false);
      return homeError('Sala não encontrada. Confere o código — ela pode já ter sido encerrada.');
    }
    if (!res.ok) throw new Error('lookup failed');
    location.href = `/sala/${room}`;
  } catch {
    setBusy(false);
    homeError('Não consegui conferir a sala agora. Tenta de novo em instantes.');
  }
}

$('join-room').addEventListener('click', joinRoom);
$('room-code-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') joinRoom();
});
