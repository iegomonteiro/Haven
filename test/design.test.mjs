// Design de app v3 (27/12/2026, corrigido pelos prints do iPhone):
// sala reestruturada como app de verdade, sem tocar na reprodução.
// Estes testes travam os defeitos dos prints: navegação duplicada,
// botões gigantes no palco, Enviar caindo de linha, emoji no menu,
// tela longa rolando e título repetido.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const home = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const room = readFileSync(new URL('../public/room.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/css/style.css', import.meta.url), 'utf8');
const design = readFileSync(new URL('../public/js/design.js', import.meta.url), 'utf8');

test('marcador do design v3 nas duas páginas', () => {
  assert.match(home, /data-design="haven-app-v5"/);
  assert.match(room, /data-design="haven-app-v5"/);
});

test('home é app: menu inferior, Transmitir no centro, abas', () => {
  assert.match(home, /class="bottom-nav"/);
  assert.match(home, /id="nav-transmit"/);
  for (const tab of ['inicio', 'salas', 'amigos', 'perfil']) {
    assert.match(home, new RegExp(`data-tab="${tab}"`), tab);
    assert.match(home, new RegExp(`data-panel="${tab}"`), tab);
  }
  assert.match(home, /id="transmit-sheet"[^>]*inert/);
  assert.match(home, /id="permanent-card"/);
});

test('sala: menu inferior único, sem seleção duplicada nem título repetido', () => {
  assert.doesNotMatch(room, /data-room-tab/);
  assert.doesNotMatch(room, /room-tabs/);
  assert.doesNotMatch(room, /<h2>Conversa<\/h2>/);
  assert.doesNotMatch(room, /<h2>Voz<\/h2>/);
  for (const panel of ['conversa', 'pessoas', 'voz']) {
    assert.match(room, new RegExp(`data-room-panel="${panel}"`), panel);
    assert.match(room, new RegExp(`data-room-nav="${panel}"`), panel);
  }
  assert.match(room, /data-room-nav="palco"/);
  assert.match(room, /bottom-nav room-nav/);
});

test('transmitir é ação central que abre folha com as fontes', () => {
  assert.match(room, /id="room-nav-transmit"/);
  assert.match(room, /id="room-transmit-sheet"[^>]*inert/);
  const sheet = room.slice(room.indexOf('id="room-transmit-sheet"'));
  for (const id of ['share-screen', 'share-file', 'share-link', 'source-actions']) {
    assert.match(sheet, new RegExp(`id="${id}"`), id);
  }
  const stage = room.slice(room.indexOf('id="stage-empty"'), room.indexOf('id="reactions-layer"'));
  assert.doesNotMatch(stage, /share-screen|source-actions/);
});

test('menu e controles sem emoji, só ícone SVG desenhado', () => {
  const nav = room.slice(room.indexOf('bottom-nav room-nav'), room.indexOf('id="room-sheet-backdrop"'));
  assert.doesNotMatch(nav, /💬|👥|🎙|▶/);
  assert.match(nav, /#ico-chat/);
  assert.match(nav, /#ico-cast/);
  assert.doesNotMatch(room, /🔊|🔇|⛶/);
  assert.match(design, /mute-peer-btn/);
  assert.match(design, /ico-mic-off/);
});

test('chat numa linha só e campos a 16px sem zoom no iPhone', () => {
  assert.match(css, /\.chat-form \{\n  display: flex; align-items: center;/);
  assert.match(css, /font-size: 16px; \/\* 16px: o iPhone não dá zoom/);
});

test('sala no celular cabe numa tela: página não rola, painel flexível', () => {
  assert.match(css, /body\[data-page="room"\] \{ height: 100dvh; overflow: hidden; \}/);
  assert.match(css, /\.side-chat \.chat-log \{ flex: 1; height: auto; min-height: 0; \}/);
  assert.match(css, /\.bottom-nav\.room-nav \{ display: grid; \}/);
});

test('preto com âmbar, Inter, sem deslize lateral, menu fixo', () => {
  assert.match(css, /--bg: #070708/);
  assert.match(css, /--amber: #f5a623/);
  assert.match(css, /font-family: "Inter"/);
  assert.match(css, /overflow-x: clip/);
  assert.match(css, /\.bottom-nav \{[^}]*position: fixed/);
});

test('folhas fechadas inertes, Esc e arrastar; papel do estado real', () => {
  assert.match(design, /sheet\.inert = true/);
  assert.match(design, /e\.key === 'Escape'/);
  assert.match(design, /dataset\.role/);
  assert.doesNotMatch(design, /1080p|Boa noite/);
});

test('design.js é só visual: nada de reprodução, voz ou qualidade', () => {
  for (const forbidden of ['RTCPeerConnection', 'getUserMedia', 'getDisplayMedia',
    'captureStream', 'addTrack', 'removeTrack', 'packetization', 'bitrate']) {
    assert.doesNotMatch(design, new RegExp(forbidden), forbidden);
  }
});

test('v5: centralização mobile, painel na mesma largura do palco', () => {
  assert.match(css, /\.room-layout \{ align-items: stretch; \}/);
  assert.match(css, /\.stage-wrap, \.side \{ width: 100%; \}/);
});

test('v5: microfone compacto sem emoji e sem bloco gigante', () => {
  assert.match(room, /class="mic-ico"/);
  assert.match(room, /Ligar microfone/);
  assert.doesNotMatch(room, /Mic mudo — tocar para falar/);
  assert.match(css, /\.btn-mic \{\n  width: auto; align-self: center;/);
});

test('v5: campo de mensagem confortável e teclado não esconde', () => {
  assert.match(room, /class="chat-send"/);
  assert.match(room, /enterkeyhint="send"/);
  assert.match(css, /body\.keyboard-open \.bottom-nav \{ display: none !important; \}/);
  assert.match(design, /visualViewport/);
});

test('v5: versão antiga na sala é anunciada, não silenciosa', () => {
  const app = readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
  const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(server, /const BUILD = 'haven-app-v5'/);
  assert.match(app, /versão antiga do HAVEN/);
  assert.match(room, /id="version-note"/);
});
