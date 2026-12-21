// Regressão do primeiro bug no celular (20/12/2026): o espectador via
// botões de fonte e o painel de qualidade sobre o vídeo, e resto da home
// acima da sala. Causa: display:flex das classes vencia o [hidden].
// Estes testes travam a correção: [hidden] manda, e cada papel da sala
// (transmitindo / espectador / livre) só vê os próprios controles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../public/css/style.css', import.meta.url), 'utf8');
const app = readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../public/room.html', import.meta.url), 'utf8');

test('[hidden] vence qualquer display de classe', () => {
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important;?\s*\}/);
});

test('espectador não vê controles de transmissão nem qualidade', () => {
  for (const id of ['source-actions', 'quality-panel', 'btn-playpause', 'btn-stop', 'seek-wrap']) {
    assert.match(css, new RegExp(`#room\\[data-role="espectador"\\] #${id}`), id);
  }
});

test('palco livre não mostra controles nem selo de qualidade', () => {
  for (const id of ['controls', 'quality-panel', 'quality-info']) {
    assert.match(css, new RegExp(`#room\\[data-role="livre"\\] #${id}`), id);
  }
});

test('app marca o papel da sala e entra com o palco no topo', () => {
  assert.match(app, /dataset\.role = !streaming \? 'livre' : mine \? 'transmitindo' : 'espectador'/);
  assert.match(app, /showOnly\('room'\)/);
});

test('elementos de transmissão nascem escondidos no HTML', () => {
  assert.match(html, /id="controls"[^>]*hidden/);
  assert.match(html, /id="quality-panel"[^>]*hidden/);
  assert.match(html, /id="quality-info"[^>]*hidden/);
  assert.match(html, /id="room"[^>]*hidden/);
});

test('nada técnico sobre o filme: qualidade fora do palco', () => {
  // Print do Iego em tela cheia (20/12/2026): o selo "recebendo
  // 960×415 · 24 fps · 540p24 (travada)" sobre o filme incomodou.
  // O indicador saiu do palco e virou linha discreta embaixo dele.
  assert.doesNotMatch(html, /quality-chip/);
  assert.doesNotMatch(css, /\.quality-chip/);
  assert.doesNotMatch(app, /quality-chip/);
  const stage = html.slice(html.indexOf('id="stage"'), html.indexOf('stage-under'));
  assert.doesNotMatch(stage, /quality-info/);
  assert.match(html, /stage-under[\s\S]*id="quality-info"/);
});
