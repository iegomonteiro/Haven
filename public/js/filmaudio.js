// Áudio do filme decodificado no próprio HAVEN, em trechos.
//
// Caso real: MKV dual audio com PT-BR em AC3/DTS. O navegador não
// toca essa faixa nem expõe o seletor, e converter o filme fora era
// o estresse. Aqui o HAVEN decodifica SÓ o áudio da faixa escolhida,
// em trechos de ~24s à frente do ponto atual (FFmpeg.wasm no aparelho
// de quem transmite, arquivo montado sem upload), e agenda cada
// trecho sincronizado com o relógio do vídeo. O vídeo segue intacto
// pelo captureStream; quem assiste recebe vídeo + essa faixa PT-BR.
//
// Filme de 3h não vira um arquivo gigante na memória: são poucos
// trechos por vez, descartados depois de tocar. Pausar congela o
// relógio do áudio junto; buscar ou trocar de faixa cancela os
// trechos agendados e ressincroniza no ponto atual, sem derrubar a
// sala nem a transmissão.

export const SEGMENT_SECONDS = 24;
const AHEAD_SECONDS = 54; // ~2 trechos de folga
const LATENCY_SECONDS = 0.08; // respiro entre agendar e tocar
const CORE_BASE = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.9/dist/esm';

/** Trechos que precisam existir para cobrir [agora, agora+folga]. */
export function segmentStarts(currentTime, duration, segment = SEGMENT_SECONDS, ahead = AHEAD_SECONDS) {
  if (!Number.isFinite(currentTime) || currentTime < 0) return [];
  const first = Math.floor(currentTime / segment) * segment;
  const starts = [];
  for (let start = first; start < currentTime + ahead; start += segment) {
    if (Number.isFinite(duration) && duration > 0 && start >= duration) break;
    starts.push(start);
  }
  return starts;
}

/**
 * Como agendar um trecho que começa em `segmentStart` do filme:
 * quando tocar no relógio do áudio e a partir de que ponto do trecho.
 * Trecho que chegou atrasado entra no meio, já sincronizado.
 */
export function schedulePlan(segmentStart, videoTime, segment = SEGMENT_SECONDS) {
  const delay = segmentStart - videoTime;
  if (delay <= -segment) return null; // trecho já passou inteiro
  return {
    delay: Math.max(0, delay) + LATENCY_SECONDS,
    offset: Math.max(0, -delay),
  };
}

async function toBlobUrl(url, type, onProgress) {
  const response = await fetch(url, { cache: 'force-cache' });
  if (!response.ok) throw new Error(`download ${response.status}`);
  const total = Number(response.headers.get('content-length')) || 0;
  if (!response.body?.getReader || !total) {
    return URL.createObjectURL(new Blob([await response.arrayBuffer()], { type }));
  }
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    onProgress?.(received / total);
  }
  return URL.createObjectURL(new Blob(chunks, { type }));
}

export class FilmAudioEngine {
  constructor({ video, onStatus = () => {} }) {
    this.video = video;
    this.onStatus = onStatus;
    this.ffmpeg = null;
    this.file = null;
    this.audioIndex = 0;
    this.ctx = null;
    this.localGain = null;
    this.streamGain = null;
    this.streamDest = null;
    this.segments = new Map(); // start -> { buffer, source, filmStart, ctxStart }
    // TODAS as fontes já agendadas/tocando, fora do mapa de trechos:
    // trecho que sai do cache não pode virar áudio órfão tocando ao
    // fundo depois de um seek. É esta lista que o cancelamento varre.
    this.liveSources = new Set();
    this.extracting = new Set();
    this.queue = Promise.resolve();
    this.timer = null;
    this.generation = 0; // invalida trechos de faixa/busca antiga
    this.failed = false;
    this.preparing = false;
    this.bound = {
      pause: () => this.ctx?.suspend().catch(() => {}),
      playing: () => { this.ctx?.resume().catch(() => {}); this.pump(); },
      // seeking dispara ANTES de o vídeo pousar no ponto novo: invalida
      // já, sem esperar o seeked — é o que mata o áudio da cena
      // anterior quando ele pula com a setinha várias vezes seguidas.
      seeking: () => this.invalidate(),
      seeked: () => this.resync(),
      waiting: () => this.ctx?.suspend().catch(() => {}),
      ended: () => this.cancelScheduled(),
    };
  }

  /** Carrega o decodificador (uma vez) e monta o arquivo. */
  async prepare(file, audioIndex) {
    // Arquivo/faixa novos: nada da geração anterior pode continuar
    // tocando nem ser reaproveitado do cache.
    this.generation += 1;
    this.cancelScheduled();
    this.segments.clear();
    this.file = file;
    this.audioIndex = audioIndex;
    this.onStatus('loading');
    if (!this.ffmpeg) {
      const { FFmpeg } = await import('/vendor/ffmpeg/index.js');
      this.ffmpeg = new FFmpeg();
      const coreURL = await toBlobUrl(`${CORE_BASE}/ffmpeg-core.js`, 'text/javascript');
      const wasmURL = await toBlobUrl(
        `${CORE_BASE}/ffmpeg-core.wasm`, 'application/wasm',
        (ratio) => this.onStatus('loading', Math.round(ratio * 100)),
      );
      await this.ffmpeg.load({ coreURL, wasmURL });
    }
    try { await this.ffmpeg.unmount('/mnt'); } catch { /* primeira vez */ }
    try { await this.ffmpeg.createDir('/mnt'); } catch { /* já existe */ }
    await this.ffmpeg.mount('WORKERFS', { files: [file] }, '/mnt');

    if (!this.ctx) {
      this.ctx = new AudioContext({ sampleRate: 48000 });
      this.streamGain = this.ctx.createGain();
      this.localGain = this.ctx.createGain();
      this.streamDest = this.ctx.createMediaStreamDestination();
      this.streamGain.connect(this.streamDest);
      this.localGain.connect(this.ctx.destination);
    }
    await this.ctx.resume().catch(() => {});
    this.onStatus('preparing');
    this.preparing = true;
    // Primeiro trecho pronto antes de começar: ninguém entra no mudo.
    const generation = this.generation;
    await this.extractSegment(Math.floor(this.video.currentTime / SEGMENT_SECONDS) * SEGMENT_SECONDS);
    if (generation === this.generation) {
      this.preparing = false;
      this.onStatus('ready');
    }
    return this.streamDest.stream;
  }

  start() {
    this.failed = false;
    for (const [event, handler] of Object.entries(this.bound)) {
      this.video.removeEventListener(event, handler);
      this.video.addEventListener(event, handler);
    }
    this.timer = setInterval(() => this.pump(), 600);
    this.pump();
  }

  async setTrack(audioIndex) {
    this.audioIndex = audioIndex;
    this.generation += 1;
    this.cancelScheduled();
    this.segments.clear();
    this.onStatus('preparing');
    this.preparing = true;
    const generation = this.generation;
    await this.extractSegment(Math.floor(this.video.currentTime / SEGMENT_SECONDS) * SEGMENT_SECONDS);
    // Seek durante a preparação: quem anuncia pronto é o pump,
    // quando o trecho do ponto novo entrar.
    if (generation === this.generation) {
      this.preparing = false;
      this.onStatus('ready');
    }
    this.pump();
  }

  setLocalVolume(volume, muted) {
    if (this.localGain) this.localGain.gain.value = muted ? 0 : volume;
  }

  /** Pausa o motor sem perder o decodificador carregado. */
  detach() {
    this.generation += 1;
    clearInterval(this.timer);
    for (const [event, handler] of Object.entries(this.bound)) {
      this.video.removeEventListener(event, handler);
    }
    this.cancelScheduled();
    this.segments.clear();
    this.ctx?.suspend().catch(() => {});
  }

  stop() {
    this.detach();
    this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.streamDest = null;
  }

  /**
   * Invalida a geração atual na hora: para e desconecta toda fonte
   * agendada/tocando e faz qualquer decodificação em andamento ser
   * descartada ao terminar. Não agenda nada — quem agenda é o
   * resync/pump já no ponto novo.
   */
  invalidate() {
    this.generation += 1;
    this.cancelScheduled();
  }

  resync() {
    this.invalidate();
    // Trechos decodificados continuam válidos; só o agendamento muda.
    // Se o trecho do ponto novo ainda não existe, a tela mostra que
    // está preparando em vez de silêncio sem explicação.
    const start = Math.floor(this.video.currentTime / SEGMENT_SECONDS) * SEGMENT_SECONDS;
    const cached = this.segments.get(start);
    if (!cached || cached.key !== `${this.audioIndex}:${start}`) {
      this.preparing = true;
      this.onStatus('preparing');
    }
    this.pump();
  }

  cancelScheduled() {
    // Varre as fontes vivas, não o mapa de trechos: fonte cujo
    // trecho já saiu do cache continua sendo parada aqui.
    // stop() + disconnect(): só stop() com o contexto suspenso
    // (seek dispara waiting/suspend) já deixou fonte antiga tocar
    // junto da nova ao retomar; desconectada, ela não tem para
    // onde sair, nem local nem para quem assiste.
    for (const source of this.liveSources) {
      try { source.stop(); } catch { /* já parou */ }
      try { source.disconnect(); } catch { /* já desconectou */ }
      source.onended = null;
    }
    this.liveSources.clear();
    for (const segment of this.segments.values()) segment.source = null;
  }

  extractSegment(start) {
    const key = `${this.audioIndex}:${start}`;
    if (this.segments.has(start) && this.segments.get(start).key === key) {
      return Promise.resolve(this.segments.get(start));
    }
    if (this.extracting.has(key)) return this.queue;
    this.extracting.add(key);
    const generation = this.generation;
    const audioIndex = this.audioIndex;
    const job = async () => {
      try {
        const out = `trecho-${audioIndex}-${start}.wav`;
        const code = await this.ffmpeg.exec([
          '-ss', String(start), '-t', String(SEGMENT_SECONDS),
          '-i', `/mnt/${this.file.name}`,
          '-map', `0:a:${audioIndex}`, '-vn',
          '-ac', '2', '-ar', '48000', '-c:a', 'pcm_s16le', '-y', out,
        ]);
        if (code !== 0) throw new Error(`ffmpeg ${code}`);
        const data = await this.ffmpeg.readFile(out);
        await this.ffmpeg.deleteFile(out).catch(() => {});
        const buffer = await this.ctx.decodeAudioData(
          data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
        );
        if (generation !== this.generation || audioIndex !== this.audioIndex) return null;
        const segment = { key, start, buffer, source: null, filmStart: 0, ctxStart: 0 };
        this.segments.set(start, segment);
        this.trimCache(start);
        return segment;
      } finally {
        this.extracting.delete(key);
      }
    };
    this.queue = this.queue.then(job, job);
    return this.queue;
  }

  trimCache(currentStart) {
    for (const start of this.segments.keys()) {
      if (start < currentStart - SEGMENT_SECONDS && !this.segments.get(start).source) {
        this.segments.delete(start);
      }
    }
    while (this.segments.size > 5) {
      const oldest = Math.min(...this.segments.keys());
      if (oldest === currentStart) break;
      // Nunca descartar trecho com fonte viva: ele viraria áudio
      // órfão fora do alcance do cancelamento.
      if (this.segments.get(oldest)?.source) break;
      this.segments.delete(oldest);
    }
  }

  pump() {
    if (!this.ctx || this.failed || this.video.paused || this.video.ended) return;
    const generation = this.generation;
    const now = this.video.currentTime;
    // Deriva grande (trava do vídeo, relógio): ressincroniza em vez
    // de deixar o áudio andando fora do filme.
    for (const segment of this.segments.values()) {
      if (!segment.source) continue;
      const heardAt = segment.filmStart + (this.ctx.currentTime - segment.ctxStart);
      if (Math.abs(now - heardAt) > 0.45 && this.ctx.state === 'running') {
        this.resync();
        return;
      }
    }
    for (const start of segmentStarts(now, this.video.duration)) {
      // Seek/troca de faixa no meio do laço: esta geração morreu,
      // não agenda mais nada dela.
      if (generation !== this.generation) return;
      const segment = this.segments.get(start);
      if (!segment || segment.key !== `${this.audioIndex}:${start}`) {
        this.extractSegment(start)
          .then(() => this.pump())
          .catch(() => this.fail());
        continue;
      }
      if (segment.source) continue;
      const plan = schedulePlan(start, now);
      if (!plan) continue;
      const source = this.ctx.createBufferSource();
      source.buffer = segment.buffer;
      source.connect(this.streamGain);
      source.connect(this.localGain);
      segment.source = source;
      segment.filmStart = start + plan.offset;
      segment.ctxStart = this.ctx.currentTime + plan.delay;
      this.liveSources.add(source);
      source.onended = () => {
        this.liveSources.delete(source);
        try { source.disconnect(); } catch { /* já desconectou */ }
        if (segment.source === source) segment.source = null;
      };
      source.start(segment.ctxStart, plan.offset);
      if (this.preparing && start <= now && now < start + SEGMENT_SECONDS) {
        this.preparing = false;
        this.onStatus('ready');
      }
    }
  }

  fail() {
    if (this.failed) return;
    this.failed = true;
    this.onStatus('error');
  }
}
