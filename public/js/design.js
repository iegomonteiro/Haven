// HAVEN — camada visual do design de app (v3, 27/12/2026).
// Só navegação de telas, folhas, painéis e ícones. Nenhuma
// reprodução, transmissão, voz ou qualidade passa por aqui: isso
// segue intacto em app.js/rtc.js/quality.js, como em 26/12/2026.
// Papel transmitir/assistir vem do estado real (data-role que o
// app.js mantém), nunca de seletor manual nem dado inventado.

const $ = (id) => document.getElementById(id);

// ---------------- home: abas do menu inferior ----------------
const panels = [...document.querySelectorAll('[data-panel]')];
const navItems = [...document.querySelectorAll('.bottom-nav [data-tab]')];

function showTab(name) {
  for (const panel of panels) panel.hidden = panel.dataset.panel !== name;
  for (const item of navItems) {
    if (item.dataset.tab === name) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  window.scrollTo({ top: 0, behavior: 'instant' });
}

for (const item of navItems) {
  item.addEventListener('click', () => showTab(item.dataset.tab));
}
for (const link of document.querySelectorAll('[data-tab-link]')) {
  link.addEventListener('click', () => showTab(link.dataset.tabLink));
}

// Notas de visitante somem quando a conta entra (cards reais aparecem).
function syncGuestNotes() {
  const logged = $('account-user') && !$('account-user').hidden;
  for (const note of document.querySelectorAll('.guest-note')) note.hidden = Boolean(logged);
}
if ($('account-user')) {
  new MutationObserver(syncGuestNotes)
    .observe($('account-user'), { attributes: true, attributeFilter: ['hidden'] });
  syncGuestNotes();
}

// ---------------- folhas (bottom sheets) ----------------
// Fechada: hidden + inert, fora da ordem de foco. Abre com foco na
// folha, fecha com Esc, toque fora, botão ou arrastando a folha
// para baixo acompanhando o dedo. Fundo travado enquanto aberta.
function makeSheet(sheet, backdrop) {
  if (!sheet) return null;
  let lastFocus = null;

  function open() {
    lastFocus = document.activeElement;
    sheet.inert = false;
    backdrop.hidden = false;
    sheet.hidden = false;
    document.body.classList.add('sheet-open');
    requestAnimationFrame(() => sheet.classList.add('open'));
    sheet.querySelector('button:not([hidden])')?.focus({ preventScroll: true });
  }
  function close() {
    if (sheet.hidden) return;
    sheet.classList.remove('open');
    sheet.style.transform = '';
    document.body.classList.remove('sheet-open');
    setTimeout(() => {
      sheet.hidden = true;
      sheet.inert = true;
      backdrop.hidden = true;
      lastFocus?.focus?.({ preventScroll: true });
    }, 220);
  }

  backdrop?.addEventListener('click', close);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !sheet.hidden) close();
  });

  let startY = null;
  let delta = 0;
  sheet.addEventListener('touchstart', (e) => {
    if (e.target.closest('button, input, select, textarea, a')) return;
    startY = e.touches[0].clientY;
    delta = 0;
  }, { passive: true });
  sheet.addEventListener('touchmove', (e) => {
    if (startY === null) return;
    delta = Math.max(0, e.touches[0].clientY - startY);
    if (delta > 4) {
      e.preventDefault();
      sheet.style.transform = `translateY(${delta}px)`;
    }
  }, { passive: false });
  sheet.addEventListener('touchend', () => {
    if (startY === null) return;
    startY = null;
    if (delta > 90) close();
    else sheet.style.transform = '';
    delta = 0;
  });

  return { open, close, isOpen: () => !sheet.hidden };
}

// Folha de transmitir da home: escolher a fonte clica na escolha
// real da home (uma fonte de verdade só) e criar clica no botão real.
const homeSheet = makeSheet($('transmit-sheet'), $('sheet-backdrop'));
function syncSheetSource() {
  const current = document.querySelector('#source-choice [aria-checked="true"]')?.dataset.source
    || localStorage.getItem('haven.source') || 'screen';
  for (const btn of document.querySelectorAll('[data-sheet-source]')) {
    btn.setAttribute('aria-checked', String(btn.dataset.sheetSource === current));
  }
}
$('nav-transmit')?.addEventListener('click', () => { syncSheetSource(); homeSheet?.open(); });
$('sheet-cancel')?.addEventListener('click', () => homeSheet?.close());
for (const btn of document.querySelectorAll('[data-sheet-source]')) {
  btn.addEventListener('click', () => {
    document.querySelector(`#source-choice [data-source="${btn.dataset.sheetSource}"]`)?.click();
    syncSheetSource();
  });
}
$('sheet-create')?.addEventListener('click', () => {
  homeSheet?.close();
  showTab('inicio');
  $('create-room')?.click();
});

// ---------------- sala: menu inferior único ----------------
// Palco / Conversa / Transmitir (centro) / Na sala / Voz. No celular
// um painel por vez embaixo do palco, sem rolar a página; no
// computador todos os painéis aparecem ao lado do palco.
const roomPanels = [...document.querySelectorAll('[data-room-panel]')];
const roomNav = [...document.querySelectorAll('[data-room-nav]')];
const mobileRoom = window.matchMedia('(max-width: 860px)');
let currentPanel = 'conversa';

function showRoomPanel(name) {
  currentPanel = name;
  for (const item of roomNav) {
    if (item.dataset.roomNav === name) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  const side = document.querySelector('.side');
  if (!mobileRoom.matches) {
    for (const panel of roomPanels) panel.classList.remove('panel-off');
    if (side) side.hidden = false;
    return;
  }
  // Palco: só o palco, sem painel embaixo.
  if (side) side.hidden = name === 'palco';
  for (const panel of roomPanels) {
    panel.classList.toggle('panel-off', panel.dataset.roomPanel !== name);
  }
}

for (const item of roomNav) {
  item.addEventListener('click', () => showRoomPanel(item.dataset.roomNav));
}
if (roomPanels.length) {
  showRoomPanel('conversa');
  mobileRoom.addEventListener?.('change', () => showRoomPanel(currentPanel));
}

// Folha de fontes da sala. Transmitir só abre com o palco livre:
// quem já transmite ou assiste não troca de fonte por aqui (o
// papel vem do estado real em data-role, mantido pelo app.js).
const roomSheet = makeSheet($('room-transmit-sheet'), $('room-sheet-backdrop'));
const roomTransmitBtn = $('room-nav-transmit');

function syncTransmitButton() {
  if (!roomTransmitBtn) return;
  const livre = $('room')?.dataset.role === 'livre' || !$('room')?.dataset.role;
  roomTransmitBtn.classList.toggle('nav-center-off', !livre);
  roomTransmitBtn.setAttribute('aria-disabled', String(!livre));
  const top = $('room-top-transmit');
  if (top) { top.disabled = !livre; top.classList.toggle('nav-center-off', !livre); }
}
if ($('room')) {
  new MutationObserver(syncTransmitButton)
    .observe($('room'), { attributes: true, attributeFilter: ['data-role'] });
  syncTransmitButton();
}
$('room-top-transmit')?.addEventListener('click', () => {
  if ($('room')?.dataset.role && $('room').dataset.role !== 'livre') return;
  roomSheet?.open();
});
roomTransmitBtn?.addEventListener('click', () => {
  if ($('room')?.dataset.role && $('room').dataset.role !== 'livre') return;
  roomSheet?.open();
});
$('room-sheet-cancel')?.addEventListener('click', () => roomSheet?.close());
for (const id of ['share-screen', 'share-file', 'share-link']) {
  $(id)?.addEventListener('click', () => roomSheet?.close());
}

// ---------------- ícones no lugar de emoji ----------------
// O app.js escreve emoji nos botões de mudo/mic/mutar (reprodução
// intocada); aqui trocamos só a apresentação por SVG desenhado,
// no padrão CENA/beaten, mantendo o texto e o significado.
const ICONS = {
  speaker: '<svg aria-hidden="true"><use href="#ico-speaker"/></svg>',
  speakerOff: '<svg aria-hidden="true"><use href="#ico-speaker-off"/></svg>',
  mic: '<svg aria-hidden="true"><use href="#ico-mic"/></svg>',
  micOff: '<svg aria-hidden="true"><use href="#ico-mic-off"/></svg>',
};

function iconify(el, icon, text) {
  const html = icon + (text ? `<span>${text}</span>` : '');
  if (el.innerHTML !== html) el.innerHTML = html;
}

function syncIcons() {
  const mute = $('btn-mute');
  if (mute && /🔊|🔇/.test(mute.textContent)) {
    const off = mute.textContent.includes('🔇');
    iconify(mute, off ? ICONS.speakerOff : ICONS.speaker, '');
    mute.setAttribute('aria-label', off ? 'Som do filme mudo neste aparelho' : 'Mudo do seu aparelho');
  }
  const mic = $('btn-mic');
  if (mic && /🎙️|🔇|⏳/.test(mic.textContent)) {
    const text = mic.textContent.replace(/🎙️|🔇|⏳/g, '').trim();
    const off = mic.textContent.includes('🔇');
    const html = `<span class="mic-ico">${off ? ICONS.micOff : ICONS.mic}</span><span>${text}</span>`;
    if (mic.innerHTML !== html) mic.innerHTML = html;
  }
  for (const btn of document.querySelectorAll('.mute-peer-btn')) {
    if (btn.textContent.includes('🔇')) {
      iconify(btn, ICONS.micOff, btn.textContent.replace(/🔇/g, '').trim());
    }
  }
  for (const micTag of document.querySelectorAll('#people .mic')) {
    if (/🔊|🎙️/.test(micTag.textContent)) {
      const speaking = micTag.textContent.includes('🔊');
      iconify(micTag, speaking ? ICONS.speaker : ICONS.mic, '');
      micTag.classList.toggle('mic-speaking', speaking);
    }
  }
  const count = $('people-count');
  if (count && /^\(\d+\)$/.test(count.textContent.trim())) {
    count.textContent = count.textContent.trim().slice(1, -1);
  }
}

if ($('room')) {
  let queued = false;
  const observer = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; syncIcons(); });
  });
  observer.observe($('room'), { childList: true, subtree: true, characterData: true });
  syncIcons();
}


// ---------------- teclado do iPhone ----------------
// Com o teclado aberto a sala encolhe para a altura visível e o
// menu inferior some: o campo de mensagem fica logo acima do
// teclado, sem ser empurrado nem escondido.
if (window.visualViewport) {
  const vv = window.visualViewport;
  const syncViewport = () => {
    document.documentElement.style.setProperty('--app-h', `${vv.height}px`);
    document.body.classList.toggle('keyboard-open', vv.height < window.innerHeight * 0.78);
  };
  vv.addEventListener('resize', syncViewport);
  vv.addEventListener('scroll', syncViewport);
  syncViewport();
}
$('chat-input')?.addEventListener('focus', () => {
  setTimeout(() => $('chat-log')?.scrollTo({ top: $('chat-log').scrollHeight }), 300);
});
