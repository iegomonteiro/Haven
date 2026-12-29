// Parâmetros de encode do filme. Paridade com o LOGE, que o Iego
// confirma que entregava imagem ótima no mesmo cenário (notebook
// fraco, 2 iPhones): captura 1080p/30 ideal, contentHint 'motion',
// degradationPreference 'disabled' (a trava é nossa, pelo fps
// real), sem teto de 720p por espectador e bitrate folgado.
// 'detail' + maintain-resolution + teto 720p era o borrão de
// 26/12/2026. Estes testes travam a paridade contra regressão.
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

test('captura da guia como no LOGE: 1080p ideal, 30 fps ideal/máximo', () => {
  assert.match(app, /width: \{ ideal: 1920 \}/);
  assert.match(app, /height: \{ ideal: 1080 \}/);
  assert.match(app, /frameRate: \{ ideal: 30, max: 30 \}/);
});

test('contentHint motion, como no LOGE', () => {
  assert.match(app, /track\.contentHint = 'motion'/);
  assert.doesNotMatch(app, /contentHint = 'detail'/);
});

test('degradationPreference disabled; quem desce é a trava (LOGE)', () => {
  assert.match(rtc, /degradationPreference = 'disabled'/);
  assert.doesNotMatch(rtc, /degradationPreference = 'maintain-/);
});

test('calibra do topo sem teto por espectador (paridade LOGE)', () => {
  assert.match(app, /state\.quality\.reset\(0\)/);
  assert.doesNotMatch(app, /quality\.reset\(source === 'screen'/);
  const quality = readFileSync(new URL('../public/js/quality.js', import.meta.url), 'utf8');
  assert.doesNotMatch(quality, /const cap = AUTO_FLOOR/);
});

test('piso de bitrate mantém o cano quente entre cenas', () => {
  assert.match(rtc, /minBitrate = Math\.round\(step\.bitrate \* 0\.6\)/);
});

test('H.264 perfil alto negociado antes de Main/Baseline', () => {
  assert.match(rtc, /profile-level-id=/);
  assert.match(rtc, /64: 3, '4d': 2, 42: 1/);
});

test('trava manual sobrevive ao parar e recomeçar', () => {
  // reset(0) incondicional apagava a escolha manual de quem
  // transmite a cada transmissão nova — sem rota de fuga do topo.
  assert.match(app, /if \(!state\.quality\.manual\) state\.quality\.reset\(0\)/);
});
