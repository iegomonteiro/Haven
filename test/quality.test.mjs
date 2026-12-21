import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QualityLock, STEPS } from '../public/js/quality.js';

function feed(lock, fps, times) {
  let result;
  for (let i = 0; i < times; i += 1) result = lock.feed(fps);
  return result;
}

test('filme 24 fps desce de 1080p30 e trava em 1080p24', () => {
  const lock = new QualityLock();
  feed(lock, 24, 2); // respiro inicial
  feed(lock, 24, 2); // perto mas sem estabilizar -> desce
  assert.equal(lock.step.label, '1080p24');
  feed(lock, 24, 6);
  assert.equal(lock.locked, true);
  assert.equal(lock.step.label, '1080p24');
});

test('nunca sobe sozinho depois de travar', () => {
  const lock = new QualityLock();
  feed(lock, 12, 3); // slideshow: desce rápido
  const settled = lock.stepIndex;
  feed(lock, 24, 10); // estabiliza e trava
  assert.equal(lock.locked, true);
  feed(lock, 60, 30); // folga enorme não faz subir
  assert.equal(lock.stepIndex, settled);
});

test('queda leve travado não mexe; colapso grave desce um e retrava', () => {
  const lock = new QualityLock();
  feed(lock, 30, 8);
  assert.equal(lock.locked, true);
  assert.equal(lock.step.label, '1080p30');
  feed(lock, 20, 10); // ~67% do alvo: queda leve
  assert.equal(lock.step.label, '1080p30');
  feed(lock, 8, 2); // colapso grave sustentado: desce um degrau
  assert.equal(lock.step.label, '1080p24');
  feed(lock, 24, 8);
  assert.equal(lock.locked, true);
});

test('piso 540p24 trava em vez de despencar sem fim', () => {
  const lock = new QualityLock();
  feed(lock, 5, 20);
  assert.equal(lock.step.label, STEPS[STEPS.length - 1].label);
  assert.equal(lock.locked, true);
});

test('manual trava no degrau escolhido e ignora leituras', () => {
  const lock = new QualityLock();
  lock.setManual(2);
  feed(lock, 3, 10);
  assert.equal(lock.step.label, '864p24');
  assert.equal(lock.locked, true);
});
