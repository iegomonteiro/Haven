// WebRTC do HAVEN: uma conexão por pessoa da sala (malha).
//
// Pensado para o elo fraco: notebook fraco transmitindo, iPhones
// assistindo. Cada espectador é uma codificação a mais no notebook,
// por isso a qualidade é travada no melhor degrau estável (quality.js)
// e o codec preferido é H.264 — o iPhone decodifica por hardware e o
// notebook codifica com menos CPU que VP9/AV1.
//
// A mídia nunca passa pelo servidor: ele só entrega a sinalização.
//
// Áudio do filme sai como música (Opus estéreo, bitrate generoso,
// sem DTX — ver audio.js); o microfone continua voz. Sem isso o
// Opus negocia mono e bitrate de chamada, e o fundo do filme some.

import { FILM_AUDIO_BITRATE, VOICE_AUDIO_BITRATE, mungeOpusAudio } from './audio.js';

const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

/**
 * Ordem de codecs de vídeo segura para o iPhone assistir.
 *
 * O Safari/iOS só decodifica H.264 com packetization-mode=1; a
 * variante mode=0 que o Chrome também oferece pode ser negociada e
 * o iPhone descarta todos os quadros em silêncio — áudio chegando,
 * vídeo preto, conexão "saudável". Por isso mode=0 sai da oferta.
 * Dentro do mode=1, High (64) > Main (4d) > Baseline (42): nitidez
 * no mesmo bitrate, e o iPhone decodifica os três por hardware.
 * VP8 fica como reserva; VP9/AV1 saem (sem decode por hardware no
 * iPhone, e o notebook fraco não pode codificar isso para dois).
 */
export function orderVideoCodecs(codecs) {
  const fmtp = (codec) => codec.sdpFmtpLine ?? '';
  const profileRank = (codec) => {
    const id = /profile-level-id=([0-9a-f]{2})/i.exec(fmtp(codec))?.[1]?.toLowerCase();
    return { 64: 3, '4d': 2, 42: 1 }[id] ?? 0;
  };
  const h264 = (codecs ?? [])
    .filter((c) => c.mimeType.toLowerCase() === 'video/h264'
      && /packetization-mode=1/.test(fmtp(c)))
    .sort((a, b) => profileRank(b) - profileRank(a));
  const vp8 = (codecs ?? []).filter((c) => c.mimeType.toLowerCase() === 'video/vp8');
  // RTX só do codec que ficou: na lista de capacidades cada RTX vem
  // logo depois do codec dele (apt=...), então RTX de VP9/AV1 e do
  // H.264 mode=0 removido não pode entrar na oferta apontando para
  // um payload que não existe nela.
  const kept = new Set([...h264, ...vp8]);
  const rtx = [];
  let previous = null;
  for (const codec of codecs ?? []) {
    if (codec.mimeType.toLowerCase() === 'video/rtx') {
      if (previous && kept.has(previous)) rtx.push(codec);
    } else {
      previous = codec;
    }
  }
  return [...h264, ...vp8, ...rtx];
}

export class RtcMesh {
  /**
   * @param {object} hooks
   * @param {(to: string, data: object) => void} hooks.sendSignal
   * @param {(peerId: string, stream: MediaStream) => void} hooks.onRemoteStream
   * @param {(peerId: string) => void} hooks.onPeerGone
   */
  constructor({ sendSignal, onRemoteStream, onPeerGone }) {
    this.sendSignal = sendSignal;
    this.onRemoteStream = onRemoteStream;
    this.onPeerGone = onPeerGone;
    this.selfId = null;
    this.peers = new Map(); // id -> { pc, polite, makingOffer, ignoreOffer }
    this.localStream = null; // transmissão (tela/arquivo)
    this.voiceStream = null; // microfone
    this.filmStreamId = null; // fluxo do filme anunciado (próprio ou remoto)
  }

  setSelf(id) { this.selfId = id; }

  /** Qual fluxo é o filme: define o papel de cada seção no SDP. */
  setFilmStreamId(id) { this.filmStreamId = id || null; }

  #ensurePeer(peerId) {
    let entry = this.peers.get(peerId);
    if (entry) return entry;

    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    // Negociação perfeita: quem tem o id menor é "educado" e cede em colisão.
    entry = { pc, polite: this.selfId < peerId, makingOffer: false, ignoreOffer: false, senders: {}, restartTimer: null, restarts: 0, negotiationPending: false };
    this.peers.set(peerId, entry);

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) this.sendSignal(peerId, { candidate });
    };
    pc.ontrack = ({ streams, track }) => {
      // Safari às vezes entrega ontrack sem streams[]: sem este
      // reserva a faixa chegava e era descartada — vídeo preto com
      // a conexão perfeita. Monta o fluxo a partir da faixa.
      const stream = streams[0] ?? new MediaStream([track]);
      this.onRemoteStream(peerId, stream, track);
    };
    pc.onnegotiationneeded = () => { this.#negotiate(peerId, entry); };
    pc.onsignalingstatechange = () => {
      // Negociação que ficou pendurada numa colisão (glare) retoma
      // assim que o estado estabiliza — sem isto um dos iPhones
      // ficava preto para sempre enquanto o outro recebia normal:
      // a oferta dele foi ignorada e ninguém tentava de novo.
      if (pc.signalingState === 'stable' && entry.negotiationPending) {
        this.#negotiate(peerId, entry);
      }
    };
    pc.onconnectionstatechange = () => {
      // Recuperação automática: conexão que cai tenta ICE restart
      // sozinha, sem a pessoa sair e voltar da sala. Só desiste se
      // o par sumiu da presença (syncPeers) ou a conexão fechou.
      if (pc.connectionState === 'connected') {
        entry.restarts = 0;
        clearTimeout(entry.restartTimer);
      } else if (['disconnected', 'failed'].includes(pc.connectionState)) {
        clearTimeout(entry.restartTimer);
        const delay = pc.connectionState === 'failed' ? 500 : 3000;
        entry.restartTimer = setTimeout(() => {
          if (this.peers.get(peerId) !== entry) return;
          if (['disconnected', 'failed'].includes(pc.connectionState) && entry.restarts < 5) {
            entry.restarts += 1;
            try { pc.restartIce(); } catch { /* renegociação seguinte tenta */ }
          }
        }, delay);
      } else if (pc.connectionState === 'closed') {
        this.#dropPeer(peerId);
      }
    };

    if (this.localStream) this.#addStream(entry, this.localStream, 'film');
    if (this.voiceStream) this.#addStream(entry, this.voiceStream, 'voice');
    return entry;
  }

  /**
   * Oferta com fila: se já há negociação em andamento (ou colisão
   * com a oferta do outro lado), marca pendente e tenta de novo
   * quando estabilizar, em vez de descartar o pedido. Descartar
   * era deixar um par sem a faixa nova para sempre.
   */
  async #negotiate(peerId, entry) {
    const { pc } = entry;
    if (entry.makingOffer || pc.signalingState !== 'stable') {
      entry.negotiationPending = true;
      return;
    }
    entry.negotiationPending = false;
    try {
      entry.makingOffer = true;
      await this.#setLocal(pc, 'offer');
      this.sendSignal(peerId, { description: pc.localDescription });
    } catch {
      entry.negotiationPending = true; // tenta de novo ao estabilizar
    } finally {
      entry.makingOffer = false;
      if (entry.negotiationPending && pc.signalingState === 'stable') {
        // Respiro curto para não girar em loop apertado se a
        // oferta estiver falhando repetido.
        setTimeout(() => {
          if (this.peers.get(peerId) === entry) this.#negotiate(peerId, entry);
        }, 500);
      }
    }
  }

  #dropPeer(peerId) {
    const entry = this.peers.get(peerId);
    if (!entry) return;
    clearTimeout(entry.restartTimer);
    entry.pc.close();
    this.peers.delete(peerId);
    this.onPeerGone(peerId);
  }

  syncPeers(peerIds) {
    for (const id of peerIds) if (id !== this.selfId) this.#ensurePeer(id);
    for (const id of [...this.peers.keys()]) if (!peerIds.includes(id)) this.#dropPeer(id);
  }

  async handleSignal(from, data) {
    const entry = this.#ensurePeer(from);
    const { pc } = entry;
    try {
      if (data.description) {
        const collision = data.description.type === 'offer'
          && (entry.makingOffer || pc.signalingState !== 'stable');
        entry.ignoreOffer = !entry.polite && collision;
        if (entry.ignoreOffer) return;
        await pc.setRemoteDescription(data.description);
        if (data.description.type === 'offer') {
          await this.#setLocal(pc, 'answer');
          this.sendSignal(from, { description: pc.localDescription });
        }
        if (entry.negotiationPending && pc.signalingState === 'stable') {
          this.#negotiate(from, entry);
        }
      } else if (data.candidate) {
        try { await pc.addIceCandidate(data.candidate); } catch { if (!entry.ignoreOffer) throw new Error('ice'); }
      }
    } catch { /* sinalização se recupera na próxima renegociação */ }
  }

  /**
   * Descrição local com o Opus do filme em modo música. Quem
   * transmite ajusta só a seção do fluxo do filme (o microfone
   * segue voz); quem assiste declara receber estéreo.
   */
  async #setLocal(pc, type) {
    const description = type === 'offer'
      ? await pc.createOffer()
      : await pc.createAnswer();
    description.sdp = mungeOpusAudio(description.sdp, {
      filmStreamId: this.localStream?.id ?? this.filmStreamId,
      voiceStreamId: this.voiceStream?.id ?? null,
    });
    await pc.setLocalDescription(description);
  }

  #addStream(entry, stream, kind = 'film', onlyTracks = null) {
    for (const track of onlyTracks ?? stream.getTracks()) {
      const sender = entry.pc.addTrack(track, stream);
      entry.senders[`${kind}-${track.kind}`] = sender;
      if (track.kind === 'video') this.#preferH264(entry.pc, sender);
      if (track.kind === 'audio') this.#tuneAudioSender(sender, kind);
    }
  }

  /** Filme e voz com bitrate e prioridade próprios: a voz não pode
   *  ser a primeira a degradar quando a rede aperta. */
  #tuneAudioSender(sender, kind) {
    try {
      const params = sender.getParameters();
      if (!params.encodings?.length) params.encodings = [{}];
      params.encodings[0].maxBitrate = kind === 'film' ? FILM_AUDIO_BITRATE : VOICE_AUDIO_BITRATE;
      params.encodings[0].priority = 'high';
      params.encodings[0].networkPriority = 'high';
      sender.setParameters(params).catch(() => {});
    } catch { /* sem ajuste, o navegador decide */ }
  }

  #preferH264(pc, sender) {
    try {
      const transceiver = pc.getTransceivers().find((t) => t.sender === sender);
      // Capacidades de ENVIO de quem transmite (não as de recepção):
      // é a oferta que o iPhone vai responder.
      const codecs = RTCRtpSender.getCapabilities?.('video')?.codecs
        ?? RTCRtpReceiver.getCapabilities?.('video')?.codecs ?? [];
      const ordered = orderVideoCodecs(codecs);
      if (transceiver?.setCodecPreferences && ordered.length) {
        transceiver.setCodecPreferences(ordered);
      }
    } catch { /* sem preferência, o navegador escolhe */ }
  }

  /** Remove os senders do filme de um par (renegocia). */
  #removeFilmSenders(entry) {
    for (const kind of ['video', 'audio']) {
      const sender = entry.senders[`film-${kind}`];
      if (!sender) continue;
      try { entry.pc.removeTrack(sender); } catch { /* já removido */ }
      delete entry.senders[`film-${kind}`];
    }
  }

  /**
   * Publica (ou troca) o fluxo da transmissão para todo mundo.
   *
   * Ciclo de vida igual ao do LOGE, que funcionava neste cenário:
   * parar REMOVE as faixas e recomeçar READICIONA, renegociando.
   * A versão anterior só trocava a faixa no mesmo sender
   * (replaceTrack null -> faixa nova) sem renegociar: no Safari do
   * iPhone a faixa remota ficava muda/preta para sempre depois de
   * parar e recomeçar — os dois iPhones pretos e sem som, sem
   * ontrack novo e sem quadro-chave novo. Com remove/add, cada
   * transmissão nova chega como faixa nova nos dois aparelhos.
   *
   * Troca de faixa DENTRO da mesma transmissão (áudio PT-BR do
   * arquivo) continua por replaceTrack, sem derrubar o vídeo; se
   * o replaceTrack recusar, cai para remove/add em vez de falhar
   * em silêncio com o sender vazio.
   */
  setLocalStream(stream) {
    const previous = this.localStream;
    this.localStream = stream;
    if (stream) this.filmStreamId = stream.id;
    for (const [peerId, entry] of this.peers) {
      if (stream && previous === stream) {
        for (const kind of ['video', 'audio']) {
          const desired = stream.getTracks().find((t) => t.kind === kind) ?? null;
          const sender = entry.senders[`film-${kind}`];
          if (!desired) {
            if (sender) {
              try { entry.pc.removeTrack(sender); } catch { /* já removido */ }
              delete entry.senders[`film-${kind}`];
            }
          } else if (!sender) {
            this.#addStream(entry, stream, 'film', [desired]);
          } else if (sender.track !== desired) {
            sender.replaceTrack(desired).then(() => {
              if (desired.kind === 'audio') this.#tuneAudioSender(sender, 'film');
            }).catch(() => {
              // replaceTrack recusado não pode deixar o sender
              // vazio em silêncio: remove e readiciona (renegocia).
              if (this.peers.get(peerId) !== entry) return;
              try { entry.pc.removeTrack(sender); } catch { /* já removido */ }
              delete entry.senders[`film-${kind}`];
              if (this.localStream === stream) {
                this.#addStream(entry, stream, 'film', [desired]);
              }
            });
          }
        }
        continue;
      }
      // Transmissão nova ou parada: ciclo completo remove/add.
      this.#removeFilmSenders(entry);
      if (stream) this.#addStream(entry, stream, 'film');
    }
  }

  setVoiceStream(stream) {
    this.voiceStream = stream;
    const track = stream?.getAudioTracks()[0] ?? null;
    for (const [peerId, entry] of this.peers) {
      const sender = entry.senders['voice-audio'];
      if (!sender) {
        if (stream) this.#addStream(entry, stream, 'voice');
        continue;
      }
      if (sender.track === track) continue;
      // replaceTrack recusado não pode deixar o mic "ligado" sem
      // ninguém ouvir: remove e readiciona o sender (renegocia),
      // igual ao ciclo do filme. Era falha silenciosa da voz.
      sender.replaceTrack(track).then(() => {
        if (track) this.#tuneAudioSender(sender, 'voice');
      }).catch(() => {
        if (this.peers.get(peerId) !== entry) return;
        try { entry.pc.removeTrack(sender); } catch { /* já removido */ }
        delete entry.senders['voice-audio'];
        if (this.voiceStream && track) {
          this.#addStream(entry, this.voiceStream, 'voice', [track]);
        }
      });
    }
  }

  /** Aplica um degrau de qualidade a todos os envios de vídeo. */
  async applyStep(step) {
    // Capturar menos quadros também alivia o notebook, não só
    // codificar menos (LOGE aplicava o teto na própria faixa).
    this.localStream?.getVideoTracks().forEach((track) => {
      track.applyConstraints?.({ frameRate: { max: step.fps } }).catch(() => {});
    });
    const jobs = [];
    for (const { pc } of this.peers.values()) {
      for (const sender of pc.getSenders()) {
        if (sender.track?.kind !== 'video') continue;
        const params = sender.getParameters();
        if (!params.encodings?.length) params.encodings = [{}];
        params.encodings[0].maxBitrate = step.bitrate;
        // Piso de bitrate: sem ele o codificador despenca o bitrate
        // em cena parada e demora a voltar quando o movimento chega
        // — os primeiros segundos da cena de ação saem borrados.
        // 60% do teto mantém o cano quente sem gastar à toa.
        params.encodings[0].minBitrate = Math.round(step.bitrate * 0.6);
        params.encodings[0].maxFramerate = step.fps;
        // Escala calculada da fonte real, não de um 1080p presumido:
        // guia menor que o degrau não é ampliada, arquivo 4K desce
        // até o degrau de verdade.
        const settings = sender.track.getSettings?.() ?? {};
        const scale = Math.max(
          1,
          (settings.width ?? 0) / step.width,
          (settings.height ?? 0) / step.height,
        );
        params.encodings[0].scaleResolutionDownBy = Number.isFinite(scale) && scale > 1
          ? scale
          : step.scale > 1 && !settings.width ? step.scale : 1;
        params.encodings[0].priority = 'high';
        params.encodings[0].networkPriority = 'high';
        // Paridade com o LOGE: degradationPreference 'disabled'.
        // A trava de qualidade é nossa (degrau medido pelo fps
        // real); 'maintain-resolution' + contentHint 'detail'
        // forçava o notebook fraco a segurar pixel e lavava a
        // imagem. Com 'disabled' o navegador não derruba a
        // resolução por dentro nem sacrifica o quadro: quem
        // desce degrau é a trava, com o indicador dizendo a
        // verdade (resolução/fps/Mbps reais do envio).
        params.degradationPreference = 'disabled';
        jobs.push(sender.setParameters(params).catch(() => {}));
      }
    }
    await Promise.all(jobs);
  }

  /**
   * Lê o envio real: fps codificado, resolução, Mbps e os sinais que
   * distinguem travamento de cena parada — limitação reportada pelo
   * navegador (qualityLimitationReason), fps que a fonte entrega
   * (media-source) e tempo de codificação por quadro. Fps codificado
   * baixo sozinho não prova nada: em cena parada o codificador pula
   * quadros legitimamente, e foi isso que derrubou a calibração até
   * o piso 540p com o filme pausado.
   *
   * Com vários espectadores (malha = uma codificação por pessoa),
   * quem manda é o pior envio: é ele que o notebook está sofrendo.
   */
  async readSendStats(previous) {
    const peers = {};
    let source = null;
    const localTrackId = this.localStream?.getVideoTracks()[0]?.id;

    for (const { pc } of this.peers.values()) {
      const stats = await pc.getStats();
      for (const report of stats.values()) {
        if (report.type === 'media-source' && report.kind === 'video') {
          if (localTrackId && report.trackIdentifier !== localTrackId) continue;
          const candidate = { frames: report.frames ?? 0, at: report.timestamp };
          if (!source || candidate.frames > source.frames) source = candidate;
          continue;
        }
        if (report.type !== 'outbound-rtp' || report.kind !== 'video') continue;
        peers[report.id] = {
          frames: report.framesEncoded ?? 0,
          bytes: report.bytesSent ?? 0,
          width: report.frameWidth ?? 0,
          height: report.frameHeight ?? 0,
          encodeTime: report.totalEncodeTime ?? 0,
          discarded: report.framesDiscarded ?? 0,
          cpuSeconds: report.qualityLimitationDurations?.cpu ?? 0,
          limitation: report.qualityLimitationReason ?? 'none',
          at: report.timestamp,
        };
      }
    }

    const entries = Object.entries(peers);
    if (!entries.length) return null; // ninguém assistindo: nada para medir

    const sample = { peers, source };
    const first = entries[0][1];
    if (!previous) {
      // Primeira amostra é só a base da conta: fps 0 aqui não é
      // leitura nenhuma e não pode alimentar a calibração.
      return {
        sample, first: true, fps: 0, mbps: 0, width: first.width, height: first.height,
        limitation: first.limitation, sourceFps: null, encodeMs: null,
      };
    }

    // Limitação mais grave entre os envios: cpu > bandwidth > other.
    const rank = { cpu: 3, bandwidth: 2, other: 1, none: 0 };
    let limitation = 'none';
    let worst = null;
    for (const [id, current] of entries) {
      if ((rank[current.limitation] ?? 0) > (rank[limitation] ?? 0)) {
        limitation = current.limitation;
      }
      const before = previous.peers?.[id];
      if (!before) continue;
      const seconds = Math.max((current.at - before.at) / 1000, 0.001);
      const frames = Math.max(0, current.frames - before.frames);
      const reading = {
        fps: frames / seconds,
        mbps: Math.max(0, ((current.bytes - before.bytes) * 8) / seconds / 1e6),
        width: current.width,
        height: current.height,
        encodeMs: frames > 0
          ? Math.max(0, ((current.encodeTime - before.encodeTime) * 1000) / frames)
          : null,
        discarded: Math.max(0, current.discarded - before.discarded),
        cpuMs: Math.max(0, (current.cpuSeconds - before.cpuSeconds) * 1000),
      };
      if (!worst || reading.fps < worst.fps) worst = reading;
    }
    if (!worst) {
      return {
        sample, fps: 0, mbps: 0, width: first.width, height: first.height,
        limitation, sourceFps: null, encodeMs: null,
      };
    }

    let sourceFps = null;
    if (source && previous.source) {
      const seconds = Math.max((source.at - previous.source.at) / 1000, 0.001);
      sourceFps = Math.max(0, (source.frames - previous.source.frames) / seconds);
    }

    return { sample, ...worst, limitation, sourceFps };
  }

  /**
   * Empurrão de recuperação do espectador: vídeo preto com a conexão
   * de pé (quadro-chave perdido, decoder do iPhone que não partiu).
   * ICE restart força renegociação e um quadro-chave novo de quem
   * transmite, sem sair da sala e sem mexer na qualidade travada.
   */
  nudgePeer(peerId) {
    const entry = this.peers.get(peerId);
    if (!entry || entry.pc.connectionState === 'closed') return false;
    try { entry.pc.restartIce(); return true; } catch { return false; }
  }

  /**
   * Quadro-chave novo para UM espectador, pedido por ele: remove e
   * readiciona só o sender de vídeo daquele par (renegocia, o áudio
   * nem percebe). Com o filme pausado/cena parada o codificador
   * manda ~1 quadro por segundo e nenhum quadro-chave novo por
   * muito tempo: quem perdeu o primeiro (ou entrou com o filme já
   * pausado) fica preto recebendo quadros que não consegue abrir,
   * e ICE restart sozinho não obriga o codificador a gerar um
   * quadro-chave. Sender novo gera. É o mesmo ciclo remove/add do
   * parar/recomeçar, só que cirúrgico num par só.
   */
  refreshVideo(peerId) {
    const entry = this.peers.get(peerId);
    const track = this.localStream?.getVideoTracks()[0];
    if (!entry || !track) return false;
    const sender = entry.senders['film-video'];
    if (sender) {
      try { entry.pc.removeTrack(sender); } catch { /* já removido */ }
      delete entry.senders['film-video'];
    }
    this.#addStream(entry, this.localStream, 'film', [track]);
    return true;
  }

  /** Recepção de vídeo de um par: bytes chegando sem quadro
   *  decodificado é a assinatura de codec recusado pelo iPhone. */
  async readReceiveStats(peerId) {
    const entry = this.peers.get(peerId);
    if (!entry) return null;
    try {
      const stats = await entry.pc.getStats();
      for (const report of stats.values()) {
        if (report.type === 'inbound-rtp' && report.kind === 'video') {
          return {
            bytes: report.bytesReceived ?? 0,
            framesDecoded: report.framesDecoded ?? 0,
            framesReceived: report.framesReceived ?? 0,
            width: report.frameWidth ?? 0,
            height: report.frameHeight ?? 0,
          };
        }
      }
    } catch { /* sem estatísticas, o vigia usa o elemento */ }
    return null;
  }

  /**
   * Reconexão da sinalização: o servidor deu um id novo e os outros
   * aparelhos derrubaram o par antigo, então as conexões daqui também
   * recomeçam do zero — syncPeers recria cada par já com filme/voz.
   */
  resetPeers() {
    for (const id of [...this.peers.keys()]) this.#dropPeer(id);
  }

  close() {
    this.resetPeers();
  }
}
