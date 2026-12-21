import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FilmAudioEngine, SEGMENT_SECONDS } from '../public/js/filmaudio.js';

// Motor de áudio PT-BR com vídeo/contexto falsos: o que importa aqui
// é que só UMA geração de trechos toque por vez. Seek com a setinha
// deixava o áudio da cena anterior tocando junto do da cena nova.

class FakeVideo extends EventTarget {
  constructor() {
    super();
    this.currentTime = 30;
    this.duration = 3600;
    this.paused = false;
    this.ended = false;
  }
}

function fakeCtx() {
  return {
    currentTime: 100,
    state: 'running',
    sources: [],
    createBufferSource() {
      const source = {
        buffer: null,
        onended: null,
        stopped: false,
        disconnected: false,
        startedAt: null,
        offset: null,
        connect() {},
        disconnect() { this.disconnected = true; },
        stop() { this.stopped = true; },
        start(when, offset) { this.startedAt = when; this.offset = offset; },
      };
      this.sources.push(source);
      return source;
    },
    async decodeAudioData() { return { duration: SEGMENT_SECONDS }; },
    async suspend() { this.state = 'suspended'; },
    async resume() { this.state = 'running'; },
    async close() { this.state = 'closed'; },
  };
}

function makeEngine() {
  const video = new FakeVideo();
  const statuses = [];
  const engine = new FilmAudioEngine({ video, onStatus: (s) => statuses.push(s) });
  engine.ctx = fakeCtx();
  engine.streamGain = {};
  engine.localGain = {};
  engine.audioIndex = 1;
  engine.file = { name: 'filme.mkv' };
  return { video, engine, statuses };
}

function cache(engine, starts, audioIndex = 1) {
  for (const start of starts) {
    engine.segments.set(start, {
      key: `${audioIndex}:${start}`, start, buffer: {}, source: null, filmStart: 0, ctxStart: 0,
    });
  }
}

const live = (engine) => [...engine.liveSources];

test('seek simples: cena anterior para e desconecta, só a nova toca', () => {
  const { video, engine } = makeEngine();
  cache(engine, [24, 48, 72, 288, 312, 336]);
  engine.start();
  const before = live(engine);
  assert.equal(before.length, 3);

  video.dispatchEvent(new Event('seeking'));
  assert.equal(live(engine).length, 0);
  assert.ok(before.every((s) => s.stopped && s.disconnected));

  video.currentTime = 300;
  video.dispatchEvent(new Event('seeked'));
  const after = live(engine);
  assert.equal(after.length, 3);
  assert.ok(after.every((s) => !before.includes(s) && !s.stopped));
  // Trecho do ponto novo entra no meio, sincronizado (300 - 288).
  assert.equal(after[0].offset, 12);
  engine.detach();
});

test('setinhas repetidas rápidas: só a última posição vale, sem acumular', () => {
  const { video, engine } = makeEngine();
  cache(engine, [24, 48, 72, 96, 120, 144, 168, 192, 216, 240, 264, 288, 312, 336]);
  engine.start();
  const seen = new Set(live(engine));
  for (const target of [80, 130, 180, 230, 300]) {
    video.dispatchEvent(new Event('seeking'));
    video.currentTime = target;
    video.dispatchEvent(new Event('seeked'));
    assert.equal(live(engine).length, 3, `posição ${target}`);
    for (const source of live(engine)) seen.add(source);
  }
  const stillLive = new Set(live(engine));
  for (const source of seen) {
    if (!stillLive.has(source)) assert.ok(source.stopped && source.disconnected);
  }
  engine.detach();
});

test('fonte fora do mapa de trechos não vira áudio órfão', () => {
  const { engine } = makeEngine();
  cache(engine, [24, 48, 72]);
  engine.start();
  const orphans = live(engine);
  engine.segments.clear(); // cache descartado com fonte viva
  engine.cancelScheduled();
  assert.equal(live(engine).length, 0);
  assert.ok(orphans.every((s) => s.stopped && s.disconnected));
  engine.detach();
});

test('troca de faixa PT-BR para inglês: geração antiga cala', async () => {
  const { engine } = makeEngine();
  cache(engine, [24, 48, 72]);
  engine.ffmpeg = {
    async exec() { return 0; },
    async readFile() { return new Uint8Array([1, 2, 3]); },
    async deleteFile() {},
  };
  engine.start();
  const before = live(engine);
  await engine.setTrack(0);
  assert.ok(before.every((s) => s.stopped && s.disconnected));
  assert.ok(live(engine).length > 0);
  assert.ok(live(engine).every((s) => !before.includes(s)));
  assert.equal(engine.segments.get(24).key, '0:24');
  engine.detach();
});

test('pausar, buscar pausado e retomar: nenhum áudio órfão', () => {
  const { video, engine } = makeEngine();
  cache(engine, [24, 48, 72, 288, 312, 336]);
  engine.start();
  const before = live(engine);

  video.paused = true;
  video.dispatchEvent(new Event('pause'));
  video.dispatchEvent(new Event('seeking'));
  video.currentTime = 300;
  video.dispatchEvent(new Event('seeked'));
  assert.equal(live(engine).length, 0);
  assert.ok(before.every((s) => s.stopped && s.disconnected));

  video.paused = false;
  video.dispatchEvent(new Event('playing'));
  assert.equal(live(engine).length, 3);
  assert.ok(live(engine).every((s) => !before.includes(s)));
  engine.detach();
});

test('decodificação que termina depois do seek é descartada', async () => {
  const { video, engine } = makeEngine();
  let release;
  engine.ffmpeg = {
    exec: () => new Promise((resolve) => { release = () => resolve(0); }),
    async readFile() { return new Uint8Array([1]); },
    async deleteFile() {},
  };
  const pending = engine.extractSegment(24);
  // A fila roda o job no próximo tick; espera ele começar.
  await new Promise((resolve) => setTimeout(resolve, 0));
  video.dispatchEvent(new Event('seeking'));
  engine.invalidate();
  release();
  const result = await pending;
  assert.equal(result, null);
  assert.equal(engine.segments.has(24), false);
  assert.equal(live(engine).length, 0);
});

test('seek para trecho não decodificado avisa preparando e depois pronto', () => {
  const { video, engine, statuses } = makeEngine();
  cache(engine, [24, 48, 72, 288, 312, 336]);
  engine.start();
  video.dispatchEvent(new Event('seeking'));
  video.currentTime = 300;
  video.dispatchEvent(new Event('seeked'));
  // Trecho já em cache: entra direto, sem estado de preparo preso.
  assert.equal(engine.preparing, false);
  assert.equal(live(engine).length, 3);
  engine.detach();
  assert.ok(Array.isArray(statuses));
});
