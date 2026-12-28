// HAVEN — camada visual do novo design (app).
// Só navegação de telas, folhas e painéis. Nenhuma reprodução,
// transmissão, voz ou qualidade passa por aqui: isso segue intacto
// em app.js/rtc.js/quality.js, como aprovado em 26/12/2026.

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

// ---------------- folha de transmitir ----------------
const sheet = $('transmit-sheet');
const backdrop = $('sheet-backdrop');

function syncSheetSource() {
  const current = document.querySelector('#source-choice [aria-checked="true"]')?.dataset.source
    || localStorage.getItem('haven.source') || 'screen';
  for (const btn of document.querySelectorAll('[data-sheet-source]')) {
    btn.setAttribute('aria-checked', String(btn.dataset.sheetSource === current));
  }
}

function openSheet() {
  if (!sheet) return;
  syncSheetSource();
  backdrop.hidden = false;
  sheet.hidden = false;
  document.body.classList.add('sheet-open');
  requestAnimationFrame(() => sheet.classList.add('open'));
}

function closeSheet() {
  if (!sheet) return;
  sheet.classList.remove('open');
  sheet.style.transform = '';
  document.body.classList.remove('sheet-open');
  setTimeout(() => { sheet.hidden = true; backdrop.hidden = true; }, 220);
}

$('nav-transmit')?.addEventListener('click', openSheet);
$('sheet-cancel')?.addEventListener('click', closeSheet);
backdrop?.addEventListener('click', closeSheet);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && sheet && !sheet.hidden) closeSheet();
});

// Escolher a fonte na folha clica na escolha real da home: uma fonte
// de verdade só (home.js salva e a sala destaca a mesma opção).
for (const btn of document.querySelectorAll('[data-sheet-source]')) {
  btn.addEventListener('click', () => {
    document.querySelector(`#source-choice [data-source="${btn.dataset.sheetSource}"]`)?.click();
    syncSheetSource();
  });
}
$('sheet-create')?.addEventListener('click', () => {
  closeSheet();
  showTab('inicio');
  $('create-room')?.click();
});

// Arrastar a folha para baixo fecha, acompanhando o dedo; fundo travado.
if (sheet) {
  let startY = null;
  let delta = 0;
  sheet.addEventListener('touchstart', (e) => {
    if (e.target.closest('button')) return;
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
    if (delta > 90) closeSheet();
    else sheet.style.transform = '';
    delta = 0;
  });
}

// ---------------- sala: painéis no celular ----------------
// No computador todos os painéis aparecem; no celular, um por vez,
// trocando pela seleção segmentada ou pelo menu inferior.
const roomTabs = [...document.querySelectorAll('[data-room-tab]')];
const roomPanels = [...document.querySelectorAll('[data-room-panel]')];
const roomNav = [...document.querySelectorAll('[data-room-nav]')];
const mobileRoom = window.matchMedia('(max-width: 860px)');

function showRoomPanel(name, { scroll = false } = {}) {
  for (const tab of roomTabs) {
    tab.setAttribute('aria-selected', String(tab.dataset.roomTab === name));
  }
  for (const item of roomNav) {
    if (item.dataset.roomNav === name) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  if (!mobileRoom.matches) {
    for (const panel of roomPanels) panel.classList.remove('panel-off');
    return;
  }
  for (const panel of roomPanels) {
    panel.classList.toggle('panel-off', panel.dataset.roomPanel !== name);
  }
  if (scroll) {
    document.querySelector(`[data-room-panel="${name}"]`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

for (const tab of roomTabs) {
  tab.addEventListener('click', () => showRoomPanel(tab.dataset.roomTab));
}
for (const item of roomNav) {
  item.addEventListener('click', () => {
    const target = item.dataset.roomNav;
    if (target === 'palco') {
      for (const nav of roomNav) {
        if (nav === item) nav.setAttribute('aria-current', 'page');
        else nav.removeAttribute('aria-current');
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    showRoomPanel(target, { scroll: true });
  });
}
if (roomTabs.length) {
  showRoomPanel('conversa');
  mobileRoom.addEventListener?.('change', () => {
    const current = document.querySelector('[data-room-tab][aria-selected="true"]')
      ?.dataset.roomTab || 'conversa';
    showRoomPanel(current);
  });
}
