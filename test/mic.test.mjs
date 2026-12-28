// Mic não pode exigir religar toda vez que abre outro app
// (21/12/2026): a intenção persiste, a faixa que morre em segundo
// plano restaura sozinha ao voltar, e só mutar manual desliga.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MicController } from '../public/js/mic.js';

class FakeTrack extends EventTarget {
  constructor() {
    super();
    this.kind = 'audio';
    this.readyState = 'live';
    this.muted = false;
    this.enabled = true;
  }
  stop() { this.readyState = 'ended'; }
  die() {
    this.readyState = 'ended';
    this.dispatchEvent(new Event('ended'));
  }
  muteEvent() {
    this.muted = true;
    this.dispatchEvent(new Event('mute'));
  }
}

function fakeStream() {
  const track = new FakeTrack();
  return {
    id: Math.random().toString(36).slice(2),
    track,
    getAudioTracks: () => [track],
    getTracks: () => [track],
  };
}

function setup({ visible = { value: true }, failNext = { value: false } } = {}) {
  const streams = [];
  const states = [];
  const published = [];
  const timers = [];
  const mic = new MicController({
    acquire: async () => {
      if (failNext.value) {
        failNext.value = false;
        throw new Error('NotAllowedError');
      }
      const stream = fakeStream();
      streams.push(stream);
      return stream;
    },
    onStream: (stream) => published.push(stream),
    onState: (status) => states.push(status),
    isVisible: () => visible.value,
    schedule: (fn) => { timers.push(fn); return timers.length; },
    cancel: () => {},
  });
  return { mic, streams, states, published, timers, visible, failNext };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('intenção persiste após a faixa morrer e restaura sozinha', async () => {
  const { mic, streams, published } = setup();
  await mic.toggle();
  assert.equal(mic.status, 'on');
  streams[0].track.die(); // trocou de app: Safari matou a faixa
  await tick();
  assert.equal(mic.wantMic, true);
  assert.equal(mic.status, 'on');
  assert.equal(streams.length, 2); // reacquire sem toque nenhum
  assert.equal(published.at(-1), streams[1]); // replaceTrack nos pares
});

test('morta em segundo plano: restaura ao voltar visível, sem tocar', async () => {
  const visible = { value: true };
  const { mic, streams, states } = setup({ visible });
  await mic.toggle();
  visible.value = false; // abriu outro app
  streams[0].track.die();
  await tick();
  assert.equal(mic.status, 'restoring'); // não vira "mudo" mentiroso
  assert.equal(streams.length, 1); // não tenta captar em segundo plano
  visible.value = true; // voltou para a sala
  await mic.handleReturn();
  assert.equal(mic.status, 'on');
  assert.equal(streams.length, 2);
  assert.ok(states.includes('restoring'));
});

test('mutar manual não restaura, nem ao voltar para a sala', async () => {
  const { mic, streams } = setup();
  await mic.toggle();
  await mic.toggle(); // mutou de verdade
  assert.equal(mic.wantMic, false);
  assert.equal(mic.status, 'off');
  assert.equal(streams[0].track.enabled, false);
  await mic.handleReturn();
  streams[0].track.die();
  await tick();
  assert.equal(mic.status, 'off');
  assert.equal(streams.length, 1); // nada reacquire contra a vontade dele
});

test('iOS exigindo gesto: bloqueado honesto, primeiro toque restaura', async () => {
  const failNext = { value: false };
  const { mic, streams } = setup({ failNext });
  await mic.toggle();
  failNext.value = true;
  streams[0].track.die();
  await tick();
  assert.equal(mic.status, 'blocked');
  assert.equal(mic.wantMic, true);
  await mic.retryOnGesture(); // toque em qualquer lugar da sala
  assert.equal(mic.status, 'on');
});

test('mute passageiro de rota não reacquire se o unmute chega', async () => {
  const { mic, streams, timers } = setup();
  await mic.toggle();
  streams[0].track.muteEvent();
  assert.equal(mic.status, 'restoring');
  streams[0].track.muted = false;
  streams[0].track.dispatchEvent(new Event('unmute'));
  assert.equal(mic.status, 'on');
  timers.forEach((fn) => fn());
  await tick();
  assert.equal(streams.length, 1);
});

test('fiação: retorno restaura mic, áudio remoto e contexto', () => {
  const app = readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
  assert.match(app, /new MicController/);
  assert.match(app, /visibilitychange/);
  assert.match(app, /pageshow/);
  assert.match(app, /Restaurando mic/);
  assert.match(app, /retryOnGesture/);
  assert.match(app, /audioContext\.state !== 'running'/);
  assert.doesNotMatch(app, /O microfone caiu\. Toca em/);
});

// 27/12/2026 22:18: clicar no mic não ligava e às vezes ficava
// preso em "restaurando microfone". Causa: getUserMedia sem
// resposta prendia a promessa de restauração para sempre, e o
// erro era engolido sem motivo. Timeout + motivo + tentar de novo.
test('captura que nunca responde sai de restaurando com timeout', async () => {
  const timers = [];
  let resolveAcquire;
  const states = [];
  const mic = new MicController({
    acquire: () => new Promise((resolve) => { resolveAcquire = resolve; }),
    onStream: () => {},
    onState: (status, _stream, error) => states.push([status, error?.name ?? null]),
    schedule: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    cancel: () => {},
    acquireTimeoutMs: 8000,
  });
  const toggling = mic.toggle();
  assert.equal(mic.status, 'restoring');
  const timeout = timers.find((t) => t.ms === 8000);
  assert.ok(timeout, 'timeout da captura precisa estar agendado');
  timeout.fn(); // iOS nunca respondeu
  assert.equal(await toggling, false);
  assert.equal(mic.status, 'blocked'); // nunca preso em restaurando
  assert.equal(mic.lastError?.name, 'TimeoutError');
  assert.deepEqual(states.at(-1), ['blocked', 'TimeoutError']);
  // Captura tardia não liga mic que ninguém pediu mais.
  const late = fakeStream();
  resolveAcquire(late);
  await tick();
  assert.equal(late.track.readyState, 'ended');
  assert.equal(mic.status, 'blocked');
});

test('depois do bloqueio, tocar de novo tenta capturar outra vez', async () => {
  let calls = 0;
  const mic = new MicController({
    acquire: async () => {
      calls += 1;
      if (calls === 1) {
        const error = new Error('denied');
        error.name = 'NotAllowedError';
        throw error;
      }
      return fakeStream();
    },
    onStream: () => {},
    onState: () => {},
    schedule: () => 0,
    cancel: () => {},
  });
  assert.equal(await mic.toggle(), false);
  assert.equal(mic.status, 'blocked');
  assert.equal(mic.lastError?.name, 'NotAllowedError');
  assert.equal(await mic.toggle(), true); // botão de tentar de novo
  assert.equal(mic.status, 'on');
  assert.equal(mic.lastError, null);
  assert.equal(calls, 2);
});

test('fiação: erro do mic aparece em português com caminho de volta', () => {
  const app = readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
  assert.match(app, /Microfone bloqueado neste aparelho/);
  assert.match(app, /Microfone não respondeu — tocar para tentar de novo/);
  assert.match(app, /Restaurando microfone… — tocar para cancelar/);
  assert.match(app, /toast\(micErrorMessage\(mic\.lastError\)\)/);
  assert.doesNotMatch(app, /Mic pausado — tocar para voltar/);
});
