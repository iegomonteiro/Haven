// Controles essenciais do player de arquivo/link (pedido do Iego,
// 28/12/2026): play/pausa, ±10s e tempo atual/total, só para quem
// transmite arquivo/link. Espectador e captura de tela/guia seguem
// sem controlar nada; o áudio PT-BR decodificado acompanha pelo
// mesmo caminho de sempre (eventos do elemento de vídeo).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canControlPlayback, clampSeekTime, formatPlaybackTime } from '../public/js/player.js';

const app = readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../public/room.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/css/style.css', import.meta.url), 'utf8');
const filmaudio = readFileSync(new URL('../public/js/filmaudio.js', import.meta.url), 'utf8');

test('só quem transmite arquivo/link controla a reprodução', () => {
  assert.equal(canControlPlayback({ isStreamer: true, source: 'file' }), true);
  assert.equal(canControlPlayback({ isStreamer: true, source: 'link' }), true);
  // Captura de tela/guia: manda o reprodutor de origem, sem botão.
  assert.equal(canControlPlayback({ isStreamer: true, source: 'screen' }), false);
  assert.equal(canControlPlayback({ isStreamer: true, source: null }), false);
  // Espectador nunca, nem com a fonte certa.
  assert.equal(canControlPlayback({ isStreamer: false, source: 'file' }), false);
  assert.equal(canControlPlayback({ isStreamer: false, source: 'link' }), false);
  assert.equal(canControlPlayback(), false);
});

test('±10s preso ao começo e ao fim do filme', () => {
  assert.equal(clampSeekTime(100, -10, 3600), 90);
  assert.equal(clampSeekTime(100, 10, 3600), 110);
  assert.equal(clampSeekTime(5, -10, 3600), 0);
  assert.equal(clampSeekTime(0, -10, 3600), 0);
  assert.equal(clampSeekTime(3595, 10, 3600), 3600);
  assert.equal(clampSeekTime(3600, 10, 3600), 3600);
  // Duração desconhecida/infinita (link ao vivo): só prende no 0.
  assert.equal(clampSeekTime(100, 10, Infinity), 110);
  assert.equal(clampSeekTime(100, 10, NaN), 110);
  assert.equal(clampSeekTime(3, -10, Infinity), 0);
});

test('tempo atual/total legível', () => {
  assert.equal(formatPlaybackTime(0), '0:00');
  assert.equal(formatPlaybackTime(7), '0:07');
  assert.equal(formatPlaybackTime(754), '12:34');
  assert.equal(formatPlaybackTime(5025), '1:23:45');
  assert.equal(formatPlaybackTime(7500), '2:05:00');
  assert.equal(formatPlaybackTime(NaN), '0:00');
  assert.equal(formatPlaybackTime(-5), '0:00');
});

test('botões do player nascem dentro da linha de avanço escondida', () => {
  const wrap = html.slice(html.indexOf('id="seek-wrap"'), html.indexOf('controls-spacer'));
  for (const id of ['btn-back10', 'btn-play-pause', 'btn-forward10', 'seek', 'time-label']) {
    assert.match(wrap, new RegExp(`id="${id}"`), id);
  }
  assert.match(html, /id="seek-wrap" class="seek-wrap" hidden/);
  for (const icon of ['ico-play', 'ico-pause', 'ico-back10', 'ico-forward10']) {
    assert.match(html, new RegExp(`id="${icon}"`), icon);
  }
  // Ícone SVG desenhado, sem emoji nos botões do player.
  assert.doesNotMatch(wrap, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
});

test('visibilidade por papel/fonte no app e no CSS', () => {
  assert.match(app, /canControlPlayback\(\{ isStreamer: mine, source: state\.localSource \}\)/);
  assert.match(app, /\$\('seek-wrap'\)\.hidden = !playerControls/);
  assert.match(css, /#room\[data-role="espectador"\] #seek-wrap/);
  assert.match(css, /#room\[data-role="espectador"\] \.ctl-player/);
  // Linha do player acima da de volume/tela cheia, some com a barra.
  assert.match(css, /\.seek-wrap \{[^}]*flex: 1 1 100%; order: -1/);
  assert.match(css, /\.controls\.idle \{ opacity: 0; pointer-events: none; \}/);
  assert.match(css, /\.time-label \{[^}]*white-space: nowrap/);
});

test('ações passam pelo elemento de vídeo, com guarda de papel', () => {
  // Play/pausa e ±10s reusam video.play/pause/currentTime: é esse
  // caminho que o motor de áudio PT-BR já escuta.
  assert.match(app, /\$\('btn-play-pause'\)\.addEventListener\('click'/);
  assert.match(app, /if \(!playerControlsOn\(\)\) return;/);
  assert.match(app, /await video\.play\(\)\.catch/);
  assert.match(app, /video\.pause\(\);/);
  assert.match(app, /seekTo\(clampSeekTime\(video\.currentTime, -10, video\.duration\)\)/);
  assert.match(app, /seekTo\(clampSeekTime\(video\.currentTime, 10, video\.duration\)\)/);
  assert.match(app, /video\.currentTime = time;/);
  // Filme acabado + play recomeça do início.
  assert.match(app, /if \(video\.ended\) video\.currentTime = 0;/);
});

test('ícone segue o estado real do vídeo, inclusive pausa externa', () => {
  assert.match(app, /const paused = video\.paused \|\| video\.ended;/);
  assert.match(app, /paused \? '#ico-play' : '#ico-pause'/);
  assert.match(app, /for \(const event of \['play', 'pause', 'ended'\]\)/);
  assert.match(app, /video\.addEventListener\(event, \(\) => \{\s*\n\s*renderPlayPause\(\);/);
});

test('áudio PT-BR decodificado acompanha pelo caminho existente', () => {
  // Sem segundo caminho: o motor escuta os eventos do elemento que
  // os botões disparam — pausa suspende, play retoma, seek invalida
  // o trecho antigo antes de pousar (sem áudio órfão, 21/12).
  assert.match(filmaudio, /pause: \(\) => this\.ctx\?\.suspend\(\)/);
  assert.match(filmaudio, /playing: \(\) => \{[^}]*this\.ctx\?\.resume\(\)/);
  assert.match(filmaudio, /seeking: \(\) => this\.invalidate\(\)/);
  assert.match(filmaudio, /seeked: \(\) => this\.resync\(\)/);
});
