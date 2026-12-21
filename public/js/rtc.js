// WebRTC do HAVEN: uma conexão por pessoa da sala (malha).
//
// Pensado para o elo fraco: notebook fraco transmitindo, iPhones
// assistindo. Cada espectador é uma codificação a mais no notebook,
// por isso a qualidade é travada no melhor degrau estável (quality.js)
// e o codec preferido é H.264 — o iPhone decodifica por hardware e o
// notebook codifica com menos CPU que VP9/AV1.
//
// A mídia nunca passa pelo servidor: ele só entrega a sinalização.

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
        await pc.setLocalDescription();
        this.sendSignal(peerId, { description: pc.localDescription });
      } catch { /* renegociação seguinte resolve */ } finally {
        entry.makingOffer = false;
      }
    };
    pc.onconnectionstatechange = () => {
      if (['failed', 'closed'].includes(pc.connectionState)) this.#dropPeer(peerId);
    };

    if (this.localStream) this.#addStream(pc, this.localStream);
    if (this.voiceStream) this.#addStream(pc, this.voiceStream);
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
          await pc.setLocalDescription();
          this.sendSignal(from, { description: pc.localDescription });
        }
      } else if (data.candidate) {
        try { await pc.addIceCandidate(data.candidate); } catch { if (!entry.ignoreOffer) throw new Error('ice'); }
      }
    } catch { /* sinalização se recupera na próxima renegociação */ }
  }

  #addStream(pc, stream) {
    for (const track of stream.getTracks()) {
      const sender = pc.addTrack(track, stream);
      if (track.kind === 'video') this.#preferH264(pc, sender);
    }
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
      if (stream) this.#addStream(pc, stream);
    }
  }

  setVoiceStream(stream) {
    const old = this.voiceStream;
    this.voiceStream = stream;
    for (const { pc } of this.peers.values()) {
      for (const sender of pc.getSenders()) {
        if (sender.track && old?.getTracks().includes(sender.track)) pc.removeTrack(sender);
      }
      if (stream) this.#addStream(pc, stream);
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
   * Lê o envio real de um espectador: fps codificado, resolução e Mbps.
   * É essa medida (não um campo que pode vir zerado) que alimenta a trava.
   */
  async readSendStats(previous) {
    for (const { pc } of this.peers.values()) {
      const stats = await pc.getStats();
      for (const report of stats.values()) {
        if (report.type !== 'outbound-rtp' || report.kind !== 'video') continue;
        const now = report.timestamp;
        const sample = {
          frames: report.framesEncoded ?? 0,
          bytes: report.bytesSent ?? 0,
          width: report.frameWidth ?? 0,
          height: report.frameHeight ?? 0,
          at: now,
        };
        if (!previous) return { sample, fps: 0, mbps: 0, ...sample };
        const seconds = Math.max((now - previous.at) / 1000, 0.001);
        return {
          sample,
          fps: Math.max(0, (sample.frames - previous.frames) / seconds),
          mbps: Math.max(0, ((sample.bytes - previous.bytes) * 8) / seconds / 1e6),
          width: sample.width,
          height: sample.height,
        };
      }
    }
    return null; // ninguém assistindo ainda: nada para medir
  }

  close() {
    for (const id of [...this.peers.keys()]) this.#dropPeer(id);
  }
}
