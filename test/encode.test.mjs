// Parâmetros de encode do filme (print do Disney+ em 25/12/2026:
// imagem lavada no iPhone). A nitidez mora em quatro lugares:
// captura da guia em 1080p, contentHint de detalhe, resolução do
// degrau preservada (quem desce é a trava) e bitrate folgado com
// piso. Estes testes travam os quatro contra regressão.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { STEPS } from '../public/js/quality.js';

const app = readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
const rtc = readFileSync(new URL('../public/js/rtc.js', import.meta.url), 'utf8');

test('bitrate folgado por degrau, rede doméstica aguenta', () => {
  const byLabel = Object.fromEntries(STEPS.map((s) => [s.label, s.bitrate]));
  assert.equal(byLabel['1080p24'], 10_000_000);
  assert.equal(byLabel['864p24'], 7_500_000);
  assert.equal(byLabel['720p24'], 6_000_000);
  assert.equal(byLabel['540p24'], 3_600_000);
  // Bitrate por pixel nunca cai ao descer: degrau menor é mais
  // nítido por pixel, não só menor.
  for (let i = 1; i < STEPS.length; i += 1) {
    const prev = STEPS[i - 1].bitrate / (STEPS[i - 1].width * STEPS[i - 1].height);
    const curr = STEPS[i].bitrate / (STEPS[i].width * STEPS[i].height);
    assert.ok(curr >= prev, `${STEPS[i].label} com menos bitrate/pixel`);
  }
});

test('captura da guia em 1080p24, sem teto escondido de 720p', () => {
  assert.match(app, /width: \{ ideal: 1920, max: 1920 \}/);
  assert.match(app, /height: \{ ideal: 1080, max: 1080 \}/);
  assert.match(app, /frameRate: \{ ideal: 24, max: 30 \}/);
});

test('filme pede detalhe, não fluidez extra', () => {
  assert.match(app, /track\.contentHint = 'detail'/);
  assert.doesNotMatch(app, /contentHint = 'motion'/);
});

test('resolução do degrau preservada; quem desce é a trava', () => {
  assert.match(rtc, /degradationPreference = 'maintain-resolution'/);
  assert.doesNotMatch(rtc, /degradationPreference = 'maintain-framerate'/);
});

test('piso de bitrate mantém o cano quente entre cenas', () => {
  assert.match(rtc, /minBitrate = Math\.round\(step\.bitrate \* 0\.6\)/);
});

test('H.264 perfil alto negociado antes de Main/Baseline', () => {
  assert.match(rtc, /profile-level-id=/);
  assert.match(rtc, /64: 3, '4d': 2, 42: 1/);
});
