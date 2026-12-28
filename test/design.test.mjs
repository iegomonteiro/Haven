// Novo design aprovado (27/12/2026): cara de app padrão CENA/beaten,
// sem tocar na reprodução. Estes testes travam a camada visual nova
// e garantem que design.js não encosta em transmissão/voz/qualidade.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const home = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const room = readFileSync(new URL('../public/room.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/css/style.css', import.meta.url), 'utf8');
const design = readFileSync(new URL('../public/js/design.js', import.meta.url), 'utf8');

test('marcador do novo design nas duas páginas', () => {
  assert.match(home, /data-design="haven-app-v2"/);
  assert.match(room, /data-design="haven-app-v2"/);
});

test('home é app: menu inferior, Transmitir no centro, abas', () => {
  assert.match(home, /class="bottom-nav"/);
  assert.match(home, /id="nav-transmit"/);
  for (const tab of ['inicio', 'salas', 'amigos', 'perfil']) {
    assert.match(home, new RegExp(`data-tab="${tab}"`), tab);
    assert.match(home, new RegExp(`data-panel="${tab}"`), tab);
  }
  assert.match(home, /id="transmit-sheet"/);
  assert.match(home, /id="permanent-card"/);
});

test('sala tem painéis Conversa/Na sala/Voz e menu inferior no celular', () => {
  for (const panel of ['conversa', 'pessoas', 'voz']) {
    assert.match(room, new RegExp(`data-room-panel="${panel}"`), panel);
    assert.match(room, new RegExp(`data-room-tab="${panel}"`), panel);
  }
  assert.match(room, /bottom-nav room-nav/);
});

test('preto com âmbar, Inter, sem deslize lateral, menu fixo', () => {
  assert.match(css, /--bg: #070708/);
  assert.match(css, /--amber: #f5a623/);
  assert.match(css, /font-family: "Inter"/);
  assert.match(css, /overflow-x: clip/);
  assert.match(css, /\.bottom-nav \{[^}]*position: fixed/);
  assert.match(css, /\.segmented \{/);
});

test('design.js é só visual: nada de reprodução, voz ou qualidade', () => {
  for (const forbidden of ['RTCPeerConnection', 'getUserMedia', 'getDisplayMedia',
    'captureStream', 'addTrack', 'removeTrack', 'packetization', 'bitrate']) {
    assert.doesNotMatch(design, new RegExp(forbidden), forbidden);
  }
});
