// Voz da sala (27/12/2026): mic "ligado" sem ninguém ouvir não
// pode ser falha silenciosa. Se o replaceTrack da faixa de voz
// for recusado, o sender é removido e readicionado (renegocia),
// igual ao ciclo do filme.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let seq = 0;
class FakeTrack {
  constructor(kind) { this.kind = kind; this.id = `track-${++seq}`; }
  getSettings() { return {}; }
  applyConstraints() { return Promise.resolve(); }
  stop() {}
}
class FakeStream {
  constructor(tracks = []) { this.id = `stream-${++seq}`; this.tracks = [...tracks]; }
  getTracks() { return [...this.tracks]; }
  getVideoTracks() { return this.tracks.filter((t) => t.kind === 'video'); }
  getAudioTracks() { return this.tracks.filter((t) => t.kind === 'audio'); }
}
class FakeSender {
  constructor(pc, track) {
    this.pc = pc; this.track = track; this.params = { encodings: [{}] };
    this.failReplace = false;
  }
  async replaceTrack(track) {
    if (this.failReplace) throw new Error('replaceTrack recusado');
    this.track = track;
  }
  getParameters() { return this.params; }
  async setParameters(p) { this.params = p; }
}
class FakePC {
  constructor() {
    this.senders = []; this.signalingState = 'stable';
    this.connectionState = 'connected'; this.localDescription = null;
    this.added = 0; this.removed = 0;
  }
  addTrack(track, stream) {
    const sender = new FakeSender(this, track);
    sender.stream = stream;
    this.senders.push(sender); this.added += 1;
    queueMicrotask(() => this.onnegotiationneeded?.());
    return sender;
  }
  removeTrack(sender) {
    sender.track = null; this.removed += 1;
    queueMicrotask(() => this.onnegotiationneeded?.());
  }
  getSenders() { return this.senders; }
  getTransceivers() { return this.senders.map((sender) => ({ sender, setCodecPreferences() {} })); }
  async createOffer() { return { type: 'offer', sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n' }; }
  async createAnswer() { return { type: 'answer', sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n' }; }
  async setLocalDescription(d) { this.localDescription = d; this.signalingState = 'stable'; }
  async setRemoteDescription() { this.signalingState = 'stable'; }
  async addIceCandidate() {}
  restartIce() {}
  async getStats() { return new Map(); }
  close() { this.connectionState = 'closed'; }
}
globalThis.MediaStream = FakeStream;
globalThis.RTCPeerConnection = FakePC;
globalThis.RTCRtpSender = { getCapabilities: () => ({ codecs: [] }) };
globalThis.RTCRtpReceiver = { getCapabilities: () => ({ codecs: [] }) };

const { RtcMesh } = await import('../public/js/rtc.js');
const tick = () => new Promise((r) => setTimeout(r, 10));

test('replaceTrack da voz recusado remove e readiciona o sender', async () => {
  const mesh = new RtcMesh({
    sendSignal: () => {}, onRemoteStream: () => {}, onPeerGone: () => {},
  });
  mesh.setSelf('iphone');
  mesh.syncPeers(['iphone', 'notebook']);
  const first = new FakeStream([new FakeTrack('audio')]);
  mesh.setVoiceStream(first);
  await tick();
  const entry = mesh.peers.get('notebook');
  const sender = entry.senders['voice-audio'];
  assert.ok(sender, 'sender de voz precisa existir');
  assert.equal(sender.track, first.getAudioTracks()[0]);

  sender.failReplace = true;
  const second = new FakeStream([new FakeTrack('audio')]);
  mesh.setVoiceStream(second); // faixa nova após restaurar o mic
  await tick();
  const renewed = entry.senders['voice-audio'];
  assert.ok(renewed, 'sender de voz precisa ser readicionado');
  assert.notEqual(renewed, sender);
  assert.equal(renewed.track, second.getAudioTracks()[0]);
  assert.equal(entry.pc.removed, 1);
});

test('fiação: voz remota pausada pelo iOS tenta tocar de novo', () => {
  const app = readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
  assert.match(app, /audio\.onpause/);
  assert.match(app, /anyPaused/);
});
