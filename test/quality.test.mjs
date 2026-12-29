import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QualityLock, STEPS } from '../public/js/quality.js';

function feed(lock, fps, times, signals = null) {
  let result;
  for (let i = 0; i < times; i += 1) result = lock.feed(fps, signals);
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
  feed(lock, 12, 5); // slideshow comprovado: desce um degrau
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

// Regressão do print de 20/12/2026: filme pausado/cena parada marcava
// 1 fps, a calibração lia como colapso, despencava até 540p24 e
// travava lá. Fps codificado baixo sem limitação real não desce.
test('cena parada/pausada não desce degrau nem trava no piso', () => {
  const lock = new QualityLock();
  feed(lock, 1, 20, { limitation: 'none', sourceFps: 1 });
  assert.equal(lock.step.label, '1080p30');
  assert.equal(lock.locked, false);
  feed(lock, 0, 10, { limitation: 'none', sourceFps: 0, paused: true });
  assert.equal(lock.step.label, '1080p30');
  // A cena volta a andar a 24 fps: trava em degrau alto, sem despencar.
  feed(lock, 24, 8, { limitation: 'none', sourceFps: 24 });
  assert.equal(lock.locked, true);
  assert.ok(lock.stepIndex <= 1, `travou em ${lock.step.label}`);
});

test('travado, cena parada não destrava; colapso de CPU desce e retrava', () => {
  const lock = new QualityLock();
  feed(lock, 24, 8, { limitation: 'none', sourceFps: 24 });
  assert.equal(lock.locked, true);
  const settled = lock.stepIndex;
  feed(lock, 1, 20, { limitation: 'none', sourceFps: 1 }); // pausa longa
  assert.equal(lock.stepIndex, settled);
  assert.equal(lock.locked, true);
  feed(lock, 6, 4, { limitation: 'cpu', sourceFps: 24 }); // colapso real
  assert.ok(lock.stepIndex > settled, 'colapso real desce degrau');
  feed(lock, 24, 8, { limitation: 'none', sourceFps: 24 });
  assert.equal(lock.locked, true);
});

test('calibração do LOGE: desabando pula degrau, estável trava alto', () => {
  const lock = new QualityLock();
  const cpu = { limitation: 'cpu', sourceFps: 30 };
  feed(lock, 10, 3, cpu); // rampa + razão < 0,45: pula um degrau (LOGE)
  assert.equal(lock.step.label, '864p24');
  feed(lock, 24, 8, { limitation: 'none', sourceFps: 24 });
  assert.equal(lock.locked, true);
  assert.equal(lock.step.label, '864p24');
});

test('piso prático 720p: 540p só com colapso sustentado comprovado', () => {
  const lock = new QualityLock();
  const cpu = { limitation: 'cpu', sourceFps: 24 };
  // Estresse contínuo desce degrau a degrau até o piso prático e trava.
  feed(lock, 8, 30, cpu);
  assert.ok(['720p24', '540p24'].includes(lock.step.label));
  // Sem limitação, nunca chega ao 540p.
  const calm = new QualityLock();
  feed(calm, 20, 30, { limitation: 'none', sourceFps: 20 });
  assert.ok(calm.stepIndex <= 3, `foi para ${calm.step.label}`);
});

test('fonte entregando e codificador atrás também é estresse', () => {
  const lock = new QualityLock();
  feed(lock, 10, 4, { limitation: 'none', sourceFps: 30 });
  assert.ok(lock.stepIndex >= 1, 'devia ter descido');
});

// Regressão de 21/12/2026: com 2 espectadores, cena de movimento
// derrubava o fps para 12/6 com a trava presa em 720p — a captura da
// guia saturava, a fonte só entregava os quadros que sobravam e o
// reason ficava 'none', então parecia cena parada. Fps intermediário
// sustentado é colapso de movimento e desce até fluir.
test('colapso de movimento sem limitação reportada desce e retrava fluido', () => {
  const lock = new QualityLock();
  lock.reset(3); // já no piso prático 720p24
  lock.setViewers(2); // sem teto por espectador (paridade LOGE)
  assert.equal(lock.step.label, '720p24');
  const choked = { limitation: 'none', sourceFps: 12, encodeMs: 30 };
  feed(lock, 24, 6, { limitation: 'none', sourceFps: 24 });
  assert.equal(lock.locked, true);
  assert.equal(lock.step.label, '720p24');
  feed(lock, 12, 4, choked); // 12 fps sustentado: desce
  assert.equal(lock.step.label, '640p24');
  feed(lock, 6, 4, { limitation: 'none', sourceFps: 6, encodeMs: 60 });
  assert.equal(lock.step.label, '540p24');
  feed(lock, 24, 8, { limitation: 'none', sourceFps: 24 });
  assert.equal(lock.locked, true);
  assert.equal(lock.step.label, '540p24');
});

test('cena parada de verdade (0-3 fps) continua sem descer', () => {
  const lock = new QualityLock();
  lock.reset(3);
  feed(lock, 24, 6, { limitation: 'none', sourceFps: 24 });
  assert.equal(lock.locked, true);
  feed(lock, 2, 20, { limitation: 'none', sourceFps: 2, encodeMs: 5 });
  assert.equal(lock.step.label, '720p24');
  assert.equal(lock.locked, true);
});

test('quadros descartados provam sufoco e descem degrau', () => {
  const lock = new QualityLock();
  lock.reset(3);
  feed(lock, 24, 6, { limitation: 'none', sourceFps: 24 });
  feed(lock, 14, 4, { limitation: 'none', sourceFps: 24, discarded: 9 });
  assert.equal(lock.step.label, '640p24');
});

// Regressão do borrão de 26/12/2026: o teto de 720p24 com 2
// espectadores fazia a imagem nascer 720p e o Preencher ampliava
// no iPhone. No LOGE não havia desconto por espectador e a imagem
// era ótima no mesmo cenário — quem manda é o fps medido.
test('segundo espectador NÃO derruba para 720p (paridade LOGE)', () => {
  const lock = new QualityLock();
  lock.reset(0); // calibra do topo, como no LOGE
  feed(lock, 24, 8, { limitation: 'none', sourceFps: 24 });
  assert.equal(lock.step.label, '1080p24');
  assert.equal(lock.locked, true);
  assert.equal(lock.setViewers(2), false); // contagem não muda degrau
  assert.equal(lock.step.label, '1080p24'); // continua 1080p com 2 iPhones
  // Calibração reabre no degrau atual: fps bom trava de novo em 1080p.
  feed(lock, 24, 6, { limitation: 'none', sourceFps: 24 });
  assert.equal(lock.locked, true);
  assert.equal(lock.step.label, '1080p24');
  lock.setManual(0);
  assert.equal(lock.setViewers(3), false); // manual manda
  assert.equal(lock.step.label, '1080p30');
});

test('sufoco real com 2 espectadores desce pelo fps, não pela contagem', () => {
  const lock = new QualityLock();
  lock.reset(0);
  lock.setViewers(2);
  feed(lock, 24, 8, { limitation: 'none', sourceFps: 24 });
  assert.equal(lock.step.label, '1080p24');
  // Cena de movimento sufocando de verdade: desce degrau a degrau.
  feed(lock, 10, 6, { limitation: 'cpu', sourceFps: 24 });
  assert.ok(lock.stepIndex >= 2, `devia ter descido, está em ${lock.step.label}`);
});

// Regressão do print de 27/12/2026 21:58: filme PAUSADO na guia do
// notebook, iPhone recebendo 580×272 · 1 fps · 540p24 (travada).
// A captura da guia continua entregando o quadro parado na taxa da
// tela (sourceFps alto) e o codificador pula os repetidos: 1 fps
// codificado com sourceFps 30 é pausa, não colapso — não desce.
test('filme pausado na guia (sourceFps alto, 1 fps) não despenca para 540p', () => {
  const lock = new QualityLock();
  const pausedTab = { limitation: 'none', sourceFps: 30, encodeMs: 2, discarded: 0, cpuMs: 0 };
  feed(lock, 1, 30, pausedTab);
  assert.equal(lock.step.label, '1080p30');
  assert.equal(lock.locked, false);
  // Limitação residual sozinha, sem codificação lenta nem descarte,
  // também não derruba quadro parado.
  feed(lock, 1, 10, { limitation: 'cpu', sourceFps: 30, encodeMs: 2, discarded: 0 });
  assert.equal(lock.step.label, '1080p30');
  // Play de novo a 24 fps: trava alto, sem ter despencado na pausa.
  feed(lock, 24, 8, { limitation: 'none', sourceFps: 24 });
  assert.equal(lock.locked, true);
  assert.ok(lock.stepIndex <= 1, `travou em ${lock.step.label}`);
});

test('pausa longa travado em 1080p não destrava nem desce', () => {
  const lock = new QualityLock();
  feed(lock, 24, 8, { limitation: 'none', sourceFps: 24 });
  assert.equal(lock.locked, true);
  feed(lock, 1, 60, { limitation: 'none', sourceFps: 30, encodeMs: 2, discarded: 0 });
  assert.equal(lock.step.label, '1080p24');
  assert.equal(lock.locked, true);
});

test('salto de calibração não atravessa o piso prático de uma vez', () => {
  const lock = new QualityLock();
  lock.reset(2); // 864p24
  const cpu = { limitation: 'cpu', sourceFps: 30 };
  feed(lock, 5, 3, cpu); // rampa + desabando: desce só até 720p
  assert.equal(lock.step.label, '720p24');
});

// Tela preta de 28/12/2026: codificador sufocado no degrau de
// partida entregando ZERO quadro com limitação de banda/CPU era
// lido como cena parada para sempre — a calibração nunca descia
// do 1080p30 e o iPhone ficava preto. Cena parada/pausa entrega
// ~1 fps; zero sustentado com limitação desce degrau.
test('zero fps codificado com limitação sustentada desce degrau', () => {
  const lock = new QualityLock();
  const stalled = { limitation: 'bandwidth', sourceFps: 30, encodeMs: null, discarded: 0, cpuMs: 0 };
  feed(lock, 0, 2, stalled);
  assert.equal(lock.step.label, '1080p30'); // ainda não: pode ser rampa
  feed(lock, 0, 1, stalled);
  assert.equal(lock.step.label, '864p24'); // desabando: pula um, sem atravessar o piso
  feed(lock, 0, 3, stalled);
  assert.equal(lock.step.label, '720p24');
  // Pausado de verdade (sinal paused) nunca desce por zero fps.
  const paused = new QualityLock();
  feed(paused, 0, 10, { limitation: 'cpu', sourceFps: 0, paused: true });
  assert.equal(paused.step.label, '1080p30');
});
