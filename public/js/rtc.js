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

import { FILM_AUDIO_BITRATE, mungeOpusMusic } from './audio.js';

const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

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
  }

  setSelf(id) { this.selfId = id; }

  #ensurePeer(peerId) {
    let entry = this.peers.get(peerId);
    if (entry) return entry;

    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    // Negociação perfeita: quem tem o id menor é "educado" e cede em colisão.
    entry = { pc, polite: this.selfId < peerId, makingOffer: false, ignoreOffer: false };
    this.peers.set(peerId, entry);

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) this.sendSignal(peerId, { candidate });
    };
    pc.ontrack = ({ streams }) => {
      if (streams[0]) this.onRemoteStream(peerId, streams[0]);
    };
    pc.onnegotiationneeded = async () => {
      try {
        entry.makingOffer = true;
        await this.#setLocal(pc, 'offer');
        this.sendSignal(peerId, { description: pc.localDescription });
      } catch { /* renegociação seguinte resolve */ } finally {
        entry.makingOffer = false;
      }
    };
    pc.onconnectionstatechange = () => {
      if (['failed', 'closed'].includes(pc.connectionState)) this.#dropPeer(peerId);
    };

    if (this.localStream) this.#addStream(pc, this.localStream, 'film');
    if (this.voiceStream) this.#addStream(pc, this.voiceStream, 'voice');
    return entry;
  }

  #dropPeer(peerId) {
    const entry = this.peers.get(peerId);
    if (!entry) return;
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
    description.sdp = mungeOpusMusic(description.sdp, this.localStream?.id ?? null);
    await pc.setLocalDescription(description);
  }

  #addStream(pc, stream, kind = 'film') {
    for (const track of stream.getTracks()) {
      const sender = pc.addTrack(track, stream);
      if (track.kind === 'video') this.#preferH264(pc, sender);
      if (track.kind === 'audio') this.#tuneAudioSender(sender, kind);
    }
  }

  /** Filme: bitrate generoso e prioridade. Voz: teto de chamada. */
  #tuneAudioSender(sender, kind) {
    try {
      const params = sender.getParameters();
      if (!params.encodings?.length) params.encodings = [{}];
      params.encodings[0].maxBitrate = kind === 'film' ? FILM_AUDIO_BITRATE : 48000;
      if (kind === 'film') {
        params.encodings[0].priority = 'high';
        params.encodings[0].networkPriority = 'high';
      }
      sender.setParameters(params).catch(() => {});
    } catch { /* sem ajuste, o navegador decide */ }
  }

  #preferH264(pc, sender) {
    try {
      const transceiver = pc.getTransceivers().find((t) => t.sender === sender);
      const codecs = RTCRtpReceiver.getCapabilities?.('video')?.codecs ?? [];
      const h264 = codecs.filter((c) => c.mimeType.toLowerCase() === 'video/h264');
      const rest = codecs.filter((c) => c.mimeType.toLowerCase() !== 'video/h264');
      if (transceiver?.setCodecPreferences && h264.length) {
        transceiver.setCodecPreferences([...h264, ...rest]);
      }
    } catch { /* sem preferência, o navegador escolhe */ }
  }

  /** Publica (ou troca) o fluxo da transmissão para todo mundo. */
  setLocalStream(stream) {
    this.localStream = stream;
    for (const { pc } of this.peers.values()) {
      // Remove os senders antigos da transmissão (mantém o microfone).
      for (const sender of pc.getSenders()) {
        if (sender.track && this.voiceStream?.getTracks().includes(sender.track)) continue;
        if (sender.track) pc.removeTrack(sender);
      }
      if (stream) this.#addStream(pc, stream, 'film');
    }
  }

  setVoiceStream(stream) {
    const old = this.voiceStream;
    this.voiceStream = stream;
    for (const { pc } of this.peers.values()) {
      for (const sender of pc.getSenders()) {
        if (sender.track && old?.getTracks().includes(sender.track)) pc.removeTrack(sender);
      }
      if (stream) this.#addStream(pc, stream, 'voice');
    }
  }

  /** Aplica um degrau de qualidade a todos os envios de vídeo. */
  async applyStep(step) {
    const jobs = [];
    for (const { pc } of this.peers.values()) {
      for (const sender of pc.getSenders()) {
        if (sender.track?.kind !== 'video') continue;
        const params = sender.getParameters();
        if (!params.encodings?.length) params.encodings = [{}];
        params.encodings[0].maxBitrate = step.bitrate;
        params.encodings[0].maxFramerate = step.fps;
        params.encodings[0].scaleResolutionDownBy = step.scale;
        // Quem manda na resolução é a trava, medida pelo fps real.
        // Nada de o navegador derrubar a resolução escondido.
        params.degradationPreference = 'maintain-resolution';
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
      return {
        sample, fps: 0, mbps: 0, width: first.width, height: first.height,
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

  close() {
    for (const id of [...this.peers.keys()]) this.#dropPeer(id);
  }
}
