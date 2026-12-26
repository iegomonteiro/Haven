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

// ------------------------------------------------------------ avatar
// Grade de avatares DiceBear: miniaturas pequenas e inteiras, sem
// sobrepor nem cortar. Escolher salva no aparelho e, logado, na conta.
import {
  AVATAR_CATEGORIES, avatarUrl, currentAccount, signIn, signUp, signOut,
  updateProfile, listFixedRooms, createFixedRoom, deleteFixedRoom,
  findProfile, listFriendships, requestFriend, acceptFriend, removeFriendship,
  listPendingInvites, answerInvite, listSessions, randomCode,
} from './account.js';
import { loadProfile, saveProfile } from './profile.js';

let account = null;
let avatarCategory = 0;
let avatarSeeds = [];

function renderAvatarPicker() {
  const cats = $('avatar-categories');
  cats.innerHTML = '';
  AVATAR_CATEGORIES.forEach(([label], index) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.textContent = label;
    chip.setAttribute('aria-selected', String(index === avatarCategory));
    chip.addEventListener('click', () => { avatarCategory = index; renderAvatarPicker(); });
    cats.appendChild(chip);
  });
  const grid = $('avatar-grid');
  grid.innerHTML = '';
  const saved = loadProfile();
  const styles = AVATAR_CATEGORIES[avatarCategory][1];
  for (const style of styles) {
    for (const seed of avatarSeeds.slice(0, 3)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'avatar-option';
      button.setAttribute('aria-pressed',
        String(saved.avatarStyle === style && saved.avatarSeed === seed));
      const img = document.createElement('img');
      img.src = avatarUrl(style, seed);
      img.alt = '';
      img.loading = 'lazy';
      button.appendChild(img);
      button.addEventListener('click', async () => {
        saveProfile({ avatarStyle: style, avatarSeed: seed });
        renderAvatarPicker();
        renderAccountHead();
        if (account) {
          account.profile = await updateProfile(account.user.id,
            { avatar_style: style, avatar_seed: seed }).catch(() => account.profile);
        }
      });
      grid.appendChild(button);
    }
  }
}
function shuffleAvatars() {
  avatarSeeds = Array.from({ length: 3 }, () => randomCode(8).toLowerCase());
  renderAvatarPicker();
}
$('avatar-shuffle').addEventListener('click', shuffleAvatars);
shuffleAvatars();

// ------------------------------------------------------------ conta
function authMessage(text) {
  const el = $('auth-message');
  el.textContent = text;
  el.hidden = !text;
}

function renderAccountHead() {
  if (!account) return;
  const { profile } = account;
  $('account-name').textContent = profile.username;
  $('friend-code').textContent = profile.friend_code;
  const saved = loadProfile();
  $('account-avatar').src = avatarUrl(
    saved.avatarStyle || profile.avatar_style,
    saved.avatarSeed || profile.avatar_seed,
  );
}

async function refreshAccountSections() {
  const logged = Boolean(account);
  $('account-guest').hidden = logged;
  $('account-user').hidden = !logged;
  for (const id of ['fixed-card', 'friends-card', 'history-card']) $(id).hidden = !logged;
  if (!logged) { $('invites-card').hidden = true; return; }
  renderAccountHead();
  await Promise.all([renderFixedRooms(), renderFriends(), renderInvites(), renderHistory()]);
}

async function loadAccount() {
  try {
    account = await currentAccount(loadProfile().name);
  } catch { account = null; }
  if (account) {
    // Perfil da conta manda no aparelho: nome, cor, avatar e id.
    saveProfile({
      name: account.profile.username,
      color: account.profile.color,
      avatarStyle: account.profile.avatar_style,
      avatarSeed: account.profile.avatar_seed,
      userId: account.user.id,
    });
    $('name-input').value = account.profile.username;
  } else {
    saveProfile({ userId: '' });
  }
  await refreshAccountSections();
}

$('auth-signin').addEventListener('click', async () => {
  try {
    await signIn($('auth-email').value.trim(), $('auth-password').value);
    authMessage('');
    await loadAccount();
  } catch (err) { authMessage(err.message); }
});
$('auth-signup').addEventListener('click', async () => {
  try {
    const { needsConfirmation } = await signUp(
      $('auth-email').value.trim(), $('auth-password').value);
    if (needsConfirmation) {
      authMessage('Conta criada. Confirma teu e-mail pelo link enviado e depois toca em Entrar.');
    } else {
      authMessage('');
      await loadAccount();
    }
  } catch (err) { authMessage(err.message); }
});
$('auth-signout').addEventListener('click', async () => {
  await signOut().catch(() => {});
  account = null;
  saveProfile({ userId: '' });
  await refreshAccountSections();
});
$('friend-code').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(account.profile.friend_code); } catch { /* código visível */ }
});

// Nome/cor editados na home também salvam na conta, sem pressa.
let profileSaveTimer = null;
$('name-input').addEventListener('input', () => {
  clearTimeout(profileSaveTimer);
  profileSaveTimer = setTimeout(async () => {
    if (!account) return;
    const name = $('name-input').value.trim().slice(0, 24);
    if (!name || name === account.profile.username) return;
    account.profile = await updateProfile(account.user.id, { username: name })
      .catch(() => account.profile);
    renderAccountHead();
  }, 800);
});

// ------------------------------------------------------------ sala permanente
// Sempre na home, logado ou não, para quem já participou e saiu:
// vem do servidor, não da conta, e não tem botão de excluir.
async function renderPermanentRooms() {
  try {
    const res = await fetch('/api/permanent-rooms');
    if (!res.ok) return;
    const { rooms } = await res.json();
    if (!rooms?.length) return;
    const list = $('permanent-list');
    list.innerHTML = '';
    for (const room of rooms) {
      const li = document.createElement('li');
      li.className = 'simple-row';
      const label = document.createElement('span');
      label.innerHTML = `<strong></strong> <span class="muted"></span>`;
      label.querySelector('strong').textContent = room.name || room.code;
      label.querySelector('.muted').textContent = `${room.code} · permanente`;
      const enter = document.createElement('button');
      enter.className = 'btn btn-primary btn-small';
      enter.textContent = 'Entrar';
      enter.addEventListener('click', () => { location.href = `/sala/${room.code}`; });
      li.append(label, enter);
      list.appendChild(li);
    }
    $('permanent-card').hidden = false;
  } catch { /* sem servidor, o código continua entrando pelo campo acima */ }
}
renderPermanentRooms();

// ------------------------------------------------------------ salas fixas
async function renderFixedRooms() {
  const list = $('fixed-list');
  const rooms = (await listFixedRooms(account.user.id).catch(() => []))
    .filter((room) => room.code !== 'SUUJBY'); // permanente já aparece acima
  list.innerHTML = rooms.length ? '' : '<li class="section-note">Nenhuma sala fixa ainda.</li>';
  for (const room of rooms) {
    const li = document.createElement('li');
    li.className = 'simple-row';
    const label = document.createElement('span');
    label.innerHTML = `<strong></strong> <span class="muted"></span>`;
    label.querySelector('strong').textContent = room.name;
    label.querySelector('.muted').textContent = room.code;
    const enter = document.createElement('button');
    enter.className = 'btn btn-primary btn-small';
    enter.textContent = 'Entrar';
    enter.addEventListener('click', () => { location.href = `/sala/${room.code}`; });
    const remove = document.createElement('button');
    remove.className = 'btn btn-ghost btn-small';
    remove.textContent = 'Excluir';
    remove.addEventListener('click', async () => {
      await deleteFixedRoom(room.id);
      renderFixedRooms();
    });
    li.append(label, enter, remove);
    list.appendChild(li);
  }
}
$('fixed-create').addEventListener('click', async () => {
  const name = $('fixed-name').value.trim() || `Sala de ${account.profile.username}`;
  try {
    await createFixedRoom(account.user.id, name);
    $('fixed-name').value = '';
    renderFixedRooms();
  } catch (err) { homeError(err.message); }
});

// ------------------------------------------------------------ amigos
function friendsMessage(text) {
  const el = $('friends-message');
  el.textContent = text;
  el.hidden = !text;
}
async function renderFriends() {
  const list = $('friends-list');
  const friendships = await listFriendships(account.user.id).catch(() => []);
  list.innerHTML = friendships.length ? '' : '<li class="section-note">Nenhum amigo ainda. Adiciona pelo nome ou código.</li>';
  for (const item of friendships) {
    const li = document.createElement('li');
    li.className = 'simple-row';
    const img = document.createElement('img');
    img.className = 'avatar-img small';
    img.src = avatarUrl(item.other.avatar_style, item.other.avatar_seed);
    img.alt = '';
    const label = document.createElement('span');
    label.textContent = item.other.username
      + (item.status === 'pending' ? (item.incoming ? ' · quer ser teu amigo' : ' · pedido enviado') : '');
    li.append(img, label);
    if (item.status === 'pending' && item.incoming) {
      const accept = document.createElement('button');
      accept.className = 'btn btn-primary btn-small';
      accept.textContent = 'Aceitar';
      accept.addEventListener('click', async () => {
        await acceptFriend(item.requester, account.user.id);
        renderFriends();
      });
      li.appendChild(accept);
    }
    const remove = document.createElement('button');
    remove.className = 'btn btn-ghost btn-small';
    remove.textContent = item.status === 'accepted' ? 'Remover' : 'Cancelar';
    remove.addEventListener('click', async () => {
      await removeFriendship(account.user.id, item.other.id);
      renderFriends();
    });
    li.appendChild(remove);
    list.appendChild(li);
  }
}
$('friend-add').addEventListener('click', async () => {
  const query = $('friend-query').value.trim();
  if (!query) return;
  const found = await findProfile(query).catch(() => null);
  if (!found) return friendsMessage('Não achei ninguém com esse nome ou código.');
  if (found.id === account.user.id) return friendsMessage('Esse é tu mesmo.');
  try {
    await requestFriend(account.user.id, found.id);
    $('friend-query').value = '';
    friendsMessage(`Pedido enviado para ${found.username}.`);
    renderFriends();
  } catch (err) { friendsMessage(err.message); }
});

// ------------------------------------------------------------ convites
async function renderInvites() {
  const invites = await listPendingInvites(account.user.id).catch(() => []);
  $('invites-card').hidden = !invites.length;
  const list = $('invites-list');
  list.innerHTML = '';
  for (const invite of invites) {
    const li = document.createElement('li');
    li.className = 'simple-row';
    const label = document.createElement('span');
    label.textContent = `${invite.from?.username || 'Alguém'} te chamou para ${invite.room_name || `a sala ${invite.room_code}`}`;
    const accept = document.createElement('button');
    accept.className = 'btn btn-primary btn-small';
    accept.textContent = 'Entrar';
    accept.addEventListener('click', async () => {
      await answerInvite(invite.id, 'accepted');
      location.href = `/sala/${invite.room_code}`;
    });
    const decline = document.createElement('button');
    decline.className = 'btn btn-ghost btn-small';
    decline.textContent = 'Recusar';
    decline.addEventListener('click', async () => {
      await answerInvite(invite.id, 'declined');
      renderInvites();
    });
    li.append(label, accept, decline);
    list.appendChild(li);
  }
}
// Convite aparece sem recarregar: checagem leve só na home, nunca na sala.
setInterval(() => { if (account && !document.hidden) renderInvites(); }, 20_000);

// ------------------------------------------------------------ histórico
async function renderHistory() {
  const list = $('history-list');
  const sessions = await listSessions(account.user.id).catch(() => []);
  list.innerHTML = sessions.length ? '' : '<li class="section-note">Nenhuma sessão ainda. A primeira entra aqui.</li>';
  for (const session of sessions) {
    const li = document.createElement('li');
    li.className = 'simple-row';
    const when = new Date(session.started_at)
      .toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' });
    const label = document.createElement('span');
    label.textContent = `${session.title || session.room_name || `Sala ${session.room_code}`}`
      + ` · ${when}`
      + (session.participants?.length ? ` · com ${session.participants.join(', ')}` : '');
    li.appendChild(label);
    list.appendChild(li);
  }
}

loadAccount();
