// Modo Preencher do espectador (25/12/2026): filme 2.39:1 do
// Disney+ dentro da guia 16:9 chegava com barras pretas dos quatro
// lados no iPhone. Estes testes travam o cálculo do zoom, a
// detecção das barras e a troca Ajustar/Preencher só no espectador.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assumedBars, detectBars, fillTransform, mergeBarSamples } from '../public/js/display.js';

const app = readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../public/room.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/css/style.css', import.meta.url), 'utf8');

test('barras assumidas: 2.39:1 dentro de 16:9', () => {
  const bars = assumedBars(1280, 720);
  assert.ok(Math.abs(bars.top - 0.128) < 0.002, `top=${bars.top}`);
  assert.equal(bars.top, bars.bottom);
  assert.equal(bars.left + bars.right, 0);
  // Quadro que já é o filme (arquivo 2.39:1): nada assumido.
  assert.deepEqual(assumedBars(1920, 804), { top: 0, bottom: 0, left: 0, right: 0 });
});

test('zoom preenche o iPhone deitado cortando as barras', () => {
  // iPhone ~19.5:9, quadro recebido 1280×720 com filme 2.39:1.
  const bars = assumedBars(1280, 720);
  const r = fillTransform({
    stageWidth: 844, stageHeight: 390, videoWidth: 1280, videoHeight: 720, bars,
  });
  // Conteúdo mostrado sem zoom: 693×290; para cobrir 844×390 o
  // zoom é 390/290 ≈ 1.345 (altura manda, lados cortam um pouco).
  assert.ok(Math.abs(r.zoom - 1.345) < 0.01, `zoom=${r.zoom}`);
  assert.ok(Math.abs(r.dx) < 1 && Math.abs(r.dy) < 1, 'conteúdo centrado');
  assert.match(r.css, /scale\(1\.34/);
});

test('zoom em palco 16:9 faz o filme encostar nas bordas', () => {
  const r = fillTransform({
    stageWidth: 1280, stageHeight: 720, videoWidth: 1280, videoHeight: 720,
    bars: assumedBars(1280, 720),
  });
  assert.ok(Math.abs(r.zoom - 2.39 / (16 / 9)) < 0.01, `zoom=${r.zoom}`);
});

test('sem barras, preencher é só o cover da tela mais larga', () => {
  const r = fillTransform({
    stageWidth: 844, stageHeight: 390, videoWidth: 1280, videoHeight: 720,
    bars: { top: 0, bottom: 0, left: 0, right: 0 },
  });
  assert.ok(Math.abs(r.zoom - 844 / 693.3) < 0.01, `zoom=${r.zoom}`);
});

test('ajuste fino +/- multiplica o zoom com teto', () => {
  const base = { stageWidth: 844, stageHeight: 390, videoWidth: 1280, videoHeight: 720, bars: assumedBars(1280, 720) };
  const less = fillTransform({ ...base, adjust: 0.94 });
  const more = fillTransform({ ...base, adjust: 1.06 });
  assert.ok(less.zoom < more.zoom);
  assert.ok(Math.abs(more.zoom / less.zoom - 1.06 / 0.94) < 0.001);
});

function frame(width, height, barTop, barBottom, subtitleRow = -1) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const inBar = y < barTop || y >= height - barBottom;
      const subtitle = y === subtitleRow && x > width * 0.3 && x < width * 0.7;
      const v = subtitle ? 240 : inBar ? 4 : 120 + ((x * 7 + y * 13) % 80);
      data[i] = v; data[i + 1] = v; data[i + 2] = v; data[i + 3] = 255;
    }
  }
  return data;
}

test('detecção acha as barras do letterbox', () => {
  // 160×90 com 12 linhas de barra em cima e embaixo (~13%).
  const bars = detectBars(frame(160, 90, 12, 12), 160, 90);
  assert.ok(Math.abs(bars.top - 12 / 90) < 0.02, `top=${bars.top}`);
  assert.ok(Math.abs(bars.bottom - 12 / 90) < 0.02, `bottom=${bars.bottom}`);
  assert.equal(bars.left + bars.right, 0);
});

test('legenda queimada na barra encurta a barra detectada', () => {
  // Legenda na linha 8 da barra superior: a detecção para antes
  // dela, então o zoom não corta a legenda inteira.
  const bars = detectBars(frame(160, 90, 12, 12, 8), 160, 90);
  assert.ok(bars.top <= 8 / 90 + 0.001, `top=${bars.top}`);
});

test('cena sem barras não inventa barra', () => {
  const bars = detectBars(frame(160, 90, 0, 0), 160, 90);
  assert.deepEqual(bars, { top: 0, bottom: 0, left: 0, right: 0 });
});

test('amostras: vale o menor lado da janela (cena escura não manda)', () => {
  const merged = mergeBarSamples([
    { top: 0.13, bottom: 0.13, left: 0, right: 0 },
    { top: 0.25, bottom: 0.25, left: 0.1, right: 0.1 }, // quadro escuro
    { top: 0.13, bottom: 0.13, left: 0, right: 0 },
  ]);
  assert.deepEqual(merged, { top: 0.13, bottom: 0.13, left: 0, right: 0 });
  assert.equal(mergeBarSamples([]), null);
});

test('botão só do espectador, preferência guardada no aparelho', () => {
  assert.match(html, /id="btn-display"[^>]*hidden/);
  assert.match(html, /id="btn-zoom-out"[^>]*hidden/);
  assert.match(html, /id="btn-zoom-in"[^>]*hidden/);
  assert.match(css, /#room\[data-role="transmitindo"\] #btn-display/);
  assert.match(app, /haven\.displayMode/);
  assert.match(app, /haven\.displayZoom/);
  // Aviso da legenda ao ligar o Preencher.
  assert.match(app, /legenda ficar cortada, toca em Ajustar/);
  // Controles continuam sumindo sozinhos no imersivo.
  assert.match(app, /controlsTimer = setTimeout\(\(\) => controls\.classList\.add\('idle'\), 3200\)/);
});

// Tela preta do reprodutor de mídia (26/12/2026): janela capturada
// preta tem que ser detectada e avisada; cena escura de filme, não.
import { isBlackFrame } from '../public/js/display.js';

test('quadro todo preto é captura morta; cena escura não', () => {
  const black = new Uint8ClampedArray(64 * 36 * 4).fill(0);
  assert.equal(isBlackFrame(black), true);
  const darkScene = new Uint8ClampedArray(64 * 36 * 4);
  for (let i = 0; i < darkScene.length; i += 4) {
    darkScene[i] = 30; darkScene[i + 1] = 25; darkScene[i + 2] = 40; darkScene[i + 3] = 255;
  }
  assert.equal(isBlackFrame(darkScene), false);
  // Letterbox com filme no meio: longe de 98,5% preto.
  assert.equal(isBlackFrame(frame(160, 90, 12, 12)), false);
  assert.equal(isBlackFrame(new Uint8ClampedArray(0)), false);
});

test('fiação: vigia de tela preta e troca de superfície', () => {
  assert.match(app, /watchBlackCapture\(stream, surface\)/);
  assert.match(app, /surfaceSwitching: 'include'/);
  assert.match(app, /janela do reprodutor está vindo preta/);
  assert.match(app, /Transmitir um arquivo/);
});
