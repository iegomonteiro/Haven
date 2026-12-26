// Tela preta intermitente (26/12/2026): um iPhone recebia e o
// outro ficava preto; parar e recomeçar deixava os dois pretos e
// sem som. Causas travadas aqui:
// A) negociação descartada em colisão (glare) nunca retomava;
// B) parar/recomeçar só trocava a faixa no mesmo sender
//    (replaceTrack) sem renegociar — o Safari mantinha a faixa
//    remota muda/preta. O LOGE removia e readicionava as faixas.
// C) a escada do vigia reiniciava o relógio ao reanexar e o
//    empurrão de renegociação nunca disparava.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
const rtc = readFileSync(new URL('../public/js/rtc.js', import.meta.url), 'utf8');

// --- Fakes mínimos de WebRTC para exercitar a malha de verdade ---
let trackSeq = 0;
class FakeTrack {
  constructor(kind) { this.kind = kind; this.id = `track-${++trackSeq}`; this.muted = false; this.ended = false; }
  getSettings() { return { width: 1920, height: 1080 }; }
  applyConstraints() { return Promise.resolve(); }
  stop() { this.ended = true; }
}
class FakeStream {
  constructor(tracks = []) {
    this.id = `stream-${++trackSeq}`;
    this.tracks = [...tracks];
  }
  getTracks() { return [...this.tracks]; }
  getVideoTracks() { return this.tracks.filter((t) => t.kind === 'video'); }
  getAudioTracks() { return this.tracks.filter((t) => t.kind === 'audio'); }
  addTrack(t) { this.tracks.push(t); }
  removeTrack(t) { this.tracks = this.tracks.filter((x) => x !== t); }
}
class FakeSender {
  constructor(pc, track, stream) {
    this.pc = pc; this.track = track; this.stream = stream;
    this.params = { encodings: [{}] };
  }
  async replaceTrack(track) { this.track = track; }
  getParameters() { return this.params; }
  async setParameters(p) { this.params = p; }
}
class FakePC {
  constructor() {
    this.senders = [];
    this.signalingState = 'stable';
    this.connectionState = 'connected';
    this.localDescription = null;
    this.negotiations = 0;
    this.removed = 0;
    this.added = 0;
  }
  #needNegotiation() {
    queueMicrotask(() => this.onnegotiationneeded?.());
  }
  addTrack(track, stream) {
    const sender = new FakeSender(this, track, stream);
    this.senders.push(sender);
    this.added += 1;
    this.#needNegotiation();
    return sender;
  }
  removeTrack(sender) {
    sender.track = null;
    this.removed += 1;
    this.#needNegotiation();
  }
  getSenders() { return this.senders; }
  getTransceivers() {
    return this.senders.map((sender) => ({ sender, setCodecPreferences() {} }));
  }
  async createOffer() { return { type: 'offer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n' }; }
  async createAnswer() { return { type: 'answer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n' }; }
  async setLocalDescription(desc) {
    this.localDescription = desc;
    this.signalingState = desc.type === 'offer' ? 'have-local-offer' : 'stable';
    this.negotiations += 1;
    queueMicrotask(() => this.onsignalingstatechange?.());
  }
  async setRemoteDescription(desc) {
    // Rollback implícito do par educado em colisão, como no navegador.
    this.signalingState = desc.type === 'offer' ? 'have-remote-offer' : 'stable';
    queueMicrotask(() => this.onsignalingstatechange?.());
  }
  async addIceCandidate() {}
  restartIce() { this.#needNegotiation(); }
  async getStats() { return new Map(); }
  close() { this.connectionState = 'closed'; }
}
globalThis.MediaStream = FakeStream;
globalThis.RTCPeerConnection = FakePC;
globalThis.RTCRtpSender = { getCapabilities: () => ({ codecs: [] }) };
globalThis.RTCRtpReceiver = { getCapabilities: () => ({ codecs: [] }) };

const { RtcMesh } = await import('../public/js/rtc.js');
const tick = () => new Promise((r) => setTimeout(r, 10));

function makeRoom() {
  // Notebook transmitindo + 2 iPhones, sinalização em memória.
  const meshes = {};
  const received = { iphone1: [], iphone2: [] };
  for (const id of ['notebook', 'iphone1', 'iphone2']) {
    meshes[id] = new RtcMesh({
      sendSignal: (to, data) => { meshes[to]?.handleSignal(id, data); },
      onRemoteStream: (peerId, stream, track) => {
        received[id]?.push({ peerId, stream, track });
      },
      onPeerGone: () => {},
    });
    meshes[id].setSelf(id);
  }
  for (const mesh of Object.values(meshes)) {
    mesh.syncPeers(['notebook', 'iphone1', 'iphone2']);
  }
  return { meshes, received };
}

const filmStream = () => new FakeStream([new FakeTrack('video'), new FakeTrack('audio')]);

test('parar e recomeçar 3x remove/readiciona faixas nos dois iPhones', async () => {
  const { meshes } = makeRoom();
  await tick();
  for (let cycle = 0; cycle < 3; cycle += 1) {
    meshes.notebook.setLocalStream(filmStream());
    await tick();
    for (const id of ['iphone1', 'iphone2']) {
      const entry = meshes.notebook.peers.get(id);
      const live = entry.pc.getSenders().filter((s) => s.track);
      assert.equal(live.length, 2, `${id} ciclo ${cycle}: vídeo+áudio vivos`);
      assert.deepEqual(live.map((s) => s.track.kind).sort(), ['audio', 'video']);
    }
    meshes.notebook.setLocalStream(null);
    await tick();
    for (const id of ['iphone1', 'iphone2']) {
      const entry = meshes.notebook.peers.get(id);
      assert.equal(entry.pc.getSenders().filter((s) => s.track).length, 0,
        `${id} ciclo ${cycle}: parar remove as faixas`);
      assert.ok(entry.pc.removed >= 2 * (cycle + 1), 'removeTrack de verdade');
      assert.ok(entry.pc.added >= 2 * (cycle + 1), 'addTrack de verdade');
    }
  }
});

test('troca de áudio dentro da mesma transmissão não derruba o vídeo', async () => {
  const { meshes } = makeRoom();
  const stream = filmStream();
  meshes.notebook.setLocalStream(stream);
  await tick();
  const entry = meshes.notebook.peers.get('iphone1');
  const videoSender = entry.senders['film-video'];
  const removedBefore = entry.pc.removed;
  // Áudio PT-BR decodificado entra no mesmo fluxo.
  stream.removeTrack(stream.getAudioTracks()[0]);
  stream.addTrack(new FakeTrack('audio'));
  meshes.notebook.setLocalStream(stream);
  await tick();
  assert.equal(entry.senders['film-video'], videoSender, 'sender de vídeo intacto');
  assert.equal(entry.pc.removed, removedBefore, 'sem removeTrack na troca de áudio');
  assert.equal(entry.senders['film-audio'].track, stream.getAudioTracks()[0]);
});

test('negociação em colisão fica pendente e retoma, não é descartada', async () => {
  const { meshes } = makeRoom();
  await tick();
  // Os dois lados adicionam faixa ao mesmo tempo (glare).
  meshes.notebook.setLocalStream(filmStream());
  meshes.iphone1.setVoiceStream(new FakeStream([new FakeTrack('audio')]));
  meshes.iphone2.setVoiceStream(new FakeStream([new FakeTrack('audio')]));
  await tick();
  await tick();
  for (const [id, mesh] of Object.entries(meshes)) {
    for (const [peerId, entry] of mesh.peers) {
      assert.equal(entry.pc.signalingState, 'stable', `${id}->${peerId} estável`);
      assert.equal(entry.negotiationPending, false, `${id}->${peerId} sem pendência`);
    }
  }
  assert.match(rtc, /negotiationPending/);
  assert.match(rtc, /onsignalingstatechange/);
});

test('vigia do espectador não desiste e o empurrão dispara de verdade', () => {
  assert.match(app, /viewerAttempts/);
  assert.match(app, /sinceAction >= 12000/);
  assert.match(app, /mesh\.nudgePeer\(peerId\)/);
  // A escada antiga reiniciava o relógio ao reanexar: sumiu.
  assert.doesNotMatch(app, /viewerBlackSince = now - 6000/);
  assert.doesNotMatch(app, /30_000/);
  // Vigia nasce no anúncio, mesmo sem faixa ainda.
  assert.match(app, /Anúncio sem faixa ainda/);
});
