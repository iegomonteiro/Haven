// Palco limpo (print do Iego, 26/12/2026): play gigante do iOS sobre
// os botões de transmitir, sem ninguém transmitindo. Quem assiste não
// pausa nada — o reprodutor de quem transmite toca o barco.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../public/css/style.css', import.meta.url), 'utf8');
const app = readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../public/room.html', import.meta.url), 'utf8');

test('sem botão/selo de pausa em aparelho nenhum', () => {
  for (const src of [html, app, css]) {
    assert.doesNotMatch(src, /btn-playpause|paused-badge|viewer-note/);
  }
});

test('vídeo do palco nasce escondido e sem controles nativos', () => {
  const tag = html.match(/<video id="stage-video"[^>]*>/)[0];
  assert.match(tag, /\bhidden\b/);
  assert.doesNotMatch(tag, /\bcontrols\b(?!list)/);
  assert.match(app, /video\.controls = false/);
  assert.match(app, /video\.removeAttribute\('controls'\)/);
  assert.match(css, /::-webkit-media-controls-start-playback-button/);
  assert.match(css, /\.stage video \{[^}]*pointer-events: none/);
});

test('palco vazio mostra só os botões de transmitir, vídeo fora', () => {
  assert.match(app, /video\.hidden = !streaming/);
  assert.match(css, /#room\[data-role="livre"\] #stage-video/);
  for (const label of ['Transmitir guia ou tela', 'Transmitir um arquivo', 'Transmitir um link de vídeo']) {
    assert.match(html, new RegExp(label));
  }
});

test('espectador mantém só o dele: Preencher, volume, tela cheia', () => {
  for (const id of ['btn-display', 'btn-mute', 'volume', 'btn-fullscreen']) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  // Gesto mínimo do iOS libera som sem desmutar quem mutou o aparelho.
  assert.match(app, /video\.muted = state\.filmMuted;\s*\n\s*video\.play\(\)\.catch/);
});
