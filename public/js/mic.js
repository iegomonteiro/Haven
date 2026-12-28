// Microfone da sala: a intenção ("quero falar") é separada do estado
// da faixa. No iPhone, trocar de app ou bloquear a tela mata/muta a
// faixa do Safari — isso não é o usuário mutando. Se ele ligou o mic,
// qualquer queda agenda restauração automática ao voltar; só o toque
// dele em mutar desliga de verdade.
//
// Limite honesto: navegador no iOS não mantém mic captando em
// segundo plano como app nativo. O que dá para garantir é a retomada
// automática e imediata ao voltar para a sala, sem tocar em nada —
// e, se o iOS exigir gesto, um único toque em qualquer lugar.

export class MicController {
  /**
   * @param {object} deps
   * @param {() => Promise<MediaStream>} deps.acquire getUserMedia da voz
   * @param {(stream: MediaStream|null) => void} deps.onStream publica/troca na malha
   * @param {(status: string, stream: MediaStream|null) => void} deps.onState
   * @param {() => boolean} [deps.isVisible]
   * @param {(fn: Function, ms: number) => any} [deps.schedule]
   * @param {(id: any) => void} [deps.cancel]
   * @param {number} [deps.acquireTimeoutMs] teto da captura: sem ele,
   *   um getUserMedia que o iOS nunca responde (prompt suprimido ao
   *   voltar ao app) prende o estado em "restaurando" para sempre e
   *   toda tentativa nova cai na mesma promessa pendurada.
   */
  constructor({ acquire, onStream, onState, isVisible, schedule, cancel, acquireTimeoutMs }) {
    this.acquire = acquire;
    this.onStream = onStream;
    this.onState = onState;
    this.isVisible = isVisible ?? (() => true);
    this.schedule = schedule ?? ((fn, ms) => setTimeout(fn, ms));
    this.cancel = cancel ?? ((id) => clearTimeout(id));
    this.acquireTimeoutMs = acquireTimeoutMs ?? 8000;

    this.wantMic = false; // intenção do usuário: só o toque muda
    this.status = 'off'; // off | on | restoring | blocked
    this.lastError = null; // motivo real da última falha (nome do erro)
    this.stream = null;
    this.everLive = false; // já captou uma vez: permissão concedida
    this.restoring = null; // promessa de restauração em voo
    this.muteTimer = null;
    this.generation = 0; // invalida restauração após mutar manual
  }

  get liveTrack() {
    const track = this.stream?.getAudioTracks?.()[0] ?? null;
    return track && track.readyState === 'live' && !track.muted ? track : null;
  }

  #setStatus(status, error = null) {
    this.status = status;
    // O motivo da falha viaja junto: botão nunca diz só "pausado"
    // quando na verdade a permissão foi negada ou a captura travou.
    this.lastError = status === 'blocked' ? error : null;
    this.onState(status, this.stream, this.lastError);
  }

  /** Toque no botão: liga (intenção) ou muta de verdade. */
  async toggle() {
    if (this.wantMic && this.status !== 'blocked') {
      this.mute();
      return false;
    }
    this.wantMic = true;
    return this.restore('toggle');
  }

  /**
   * Captura com teto de tempo. Se o navegador não responder dentro
   * do prazo, a tentativa falha com TimeoutError e o estado sai de
   * "restaurando" para bloqueado com motivo — nunca preso. Se a
   * captura responder tarde demais, a faixa tardia é encerrada em
   * vez de ligar um mic que ninguém pediu mais.
   */
  #acquireWithTimeout() {
    let timedOut = false;
    const attempt = Promise.resolve().then(() => this.acquire());
    attempt.then((stream) => {
      if (timedOut) {
        for (const track of stream?.getTracks?.() ?? []) track.stop();
      }
    }, () => {});
    return Promise.race([
      attempt,
      new Promise((_, reject) => {
        this.schedule(() => {
          timedOut = true;
          const error = new Error('A captura do microfone não respondeu.');
          error.name = 'TimeoutError';
          reject(error);
        }, this.acquireTimeoutMs);
      }),
    ]);
  }

  /** Mutar manual: a única coisa que desliga a intenção. */
  mute() {
    this.wantMic = false;
    this.generation += 1;
    this.#clearMuteTimer();
    for (const track of this.stream?.getAudioTracks?.() ?? []) track.enabled = false;
    this.#setStatus('off');
  }

  /** Sair da sala: encerra tudo. */
  dispose() {
    this.wantMic = false;
    this.generation += 1;
    this.#clearMuteTimer();
    for (const track of this.stream?.getTracks?.() ?? []) track.stop();
    this.stream = null;
    this.status = 'off';
  }

  #clearMuteTimer() {
    if (this.muteTimer !== null) {
      this.cancel(this.muteTimer);
      this.muteTimer = null;
    }
  }

  /**
   * Restaura o mic se a intenção continua ligada. Faixa viva só
   * reabilita; faixa morta/muda reacquire e troca nos pares via
   * onStream (replaceTrack, sem renegociar do zero).
   */
  async restore(reason = 'return') {
    if (!this.wantMic) return false;
    if (this.restoring) return this.restoring;

    const live = this.liveTrack;
    if (live) {
      live.enabled = true;
      if (this.status !== 'on') this.#setStatus('on');
      return true;
    }
    // Em segundo plano o iOS não entrega mic: espera voltar em vez
    // de falhar e marcar bloqueado à toa.
    if (!this.isVisible()) {
      if (this.status === 'on') this.#setStatus('restoring');
      return false;
    }

    const generation = this.generation;
    this.#setStatus('restoring');
    this.restoring = (async () => {
      try {
        const stream = await this.#acquireWithTimeout();
        if (!this.wantMic || generation !== this.generation) {
          for (const track of stream.getTracks()) track.stop();
          return false;
        }
        this.#adopt(stream);
        this.#setStatus('on');
        return true;
      } catch (error) {
        if (!this.wantMic || generation !== this.generation) return false;
        // Falha honesta com motivo: permissão negada, aparelho sem
        // mic, captura ocupada ou timeout saem de "restaurando"
        // para bloqueado, e o botão vira "tentar de novo".
        // iOS pode exigir gesto ao voltar: intenção fica de pé e o
        // primeiro toque na sala tenta de novo (retryOnGesture).
        this.#setStatus('blocked', error);
        return false;
      } finally {
        this.restoring = null;
      }
    })();
    return this.restoring;
  }

  /** Primeiro toque em qualquer lugar da sala após bloqueio do iOS. */
  retryOnGesture() {
    if (this.wantMic && this.status === 'blocked' && this.everLive) {
      return this.restore('gesture');
    }
    return null;
  }

  /** Voltou para a sala (visibilitychange/pageshow/focus/bfcache). */
  handleReturn() {
    if (!this.wantMic) return null;
    // A faixa pode ter morrido em segundo plano sem evento nenhum:
    // conferir o estado real, não confiar no status guardado.
    if (!this.liveTrack && this.status === 'on') this.#setStatus('restoring');
    return this.restore('return');
  }

  #adopt(stream) {
    const previous = this.stream;
    this.stream = stream;
    this.everLive = true;
    for (const track of stream.getAudioTracks()) {
      track.enabled = this.wantMic;
      track.addEventListener('ended', () => this.#trackDied(track));
      track.addEventListener('mute', () => this.#trackMuted(track));
      track.addEventListener('unmute', () => {
        if (this.stream?.getAudioTracks?.().includes(track) && this.wantMic) {
          this.#clearMuteTimer();
          track.enabled = true;
          if (this.status !== 'on') this.#setStatus('on');
        }
      });
    }
    if (previous && previous !== stream) {
      for (const track of previous.getTracks()) {
        if (track.readyState === 'live') track.stop();
      }
    }
    this.onStream(stream);
  }

  #trackDied(track) {
    if (!this.stream?.getAudioTracks?.().includes(track)) return;
    if (!this.wantMic) {
      if (this.status !== 'off') this.#setStatus('off');
      return;
    }
    // Caiu sem ele mutar (troca de app, fone, rota): intenção segue
    // ligada e a restauração é automática — visível agora ou ao voltar.
    this.#setStatus('restoring');
    this.restore('ended');
  }

  #trackMuted(track) {
    if (!this.stream?.getAudioTracks?.().includes(track) || !this.wantMic) return;
    if (this.status === 'on') this.#setStatus('restoring');
    // Mute pode ser passageiro (rota trocando): dá um instante para
    // o unmute chegar antes de reacquire uma faixa nova.
    this.#clearMuteTimer();
    this.muteTimer = this.schedule(() => {
      this.muteTimer = null;
      if (this.wantMic && !this.liveTrack) this.restore('muted');
    }, 900);
  }
}
