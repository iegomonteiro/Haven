// Áudio do filme como música, não como chamada de voz (21/12/2026):
// sem processamento de voz na captura, Opus estéreo com bitrate
// generoso e sem DTX, microfone da sala com processamento próprio.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  FILM_AUDIO_BITRATE,
  FILM_AUDIO_CONSTRAINTS,
  VOICE_AUDIO_CONSTRAINTS,
  mungeOpusMusic,
  opusMusicFmtp,
} from '../public/js/audio.js';

test('captura do filme sem processamento de voz, estéreo', () => {
  assert.equal(FILM_AUDIO_CONSTRAINTS.echoCancellation, false);
  assert.equal(FILM_AUDIO_CONSTRAINTS.noiseSuppression, false);
  assert.equal(FILM_AUDIO_CONSTRAINTS.autoGainControl, false);
  assert.equal(FILM_AUDIO_CONSTRAINTS.channelCount.ideal, 2);
});

test('microfone mantém processamento de voz, separado do filme', () => {
  assert.equal(VOICE_AUDIO_CONSTRAINTS.echoCancellation, true);
  assert.equal(VOICE_AUDIO_CONSTRAINTS.noiseSuppression, true);
  assert.equal(VOICE_AUDIO_CONSTRAINTS.autoGainControl, true);
});

test('Opus do filme: estéreo, bitrate generoso, sem DTX', () => {
  assert.ok(FILM_AUDIO_BITRATE >= 128000);
  const fmtp = opusMusicFmtp('minptime=10;useinbandfec=1');
  assert.match(fmtp, /stereo=1/);
  assert.match(fmtp, /sprop-stereo=1/);
  assert.match(fmtp, /usedtx=0/);
  assert.match(fmtp, new RegExp(`maxaveragebitrate=${FILM_AUDIO_BITRATE}`));
  assert.match(fmtp, /minptime=10/); // preserva o resto
  assert.match(fmtp, /useinbandfec=1/);
});

const SDP = [
  'v=0',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111',
  'a=mid:0',
  'a=rtpmap:111 opus/48000/2',
  'a=fmtp:111 minptime=10;useinbandfec=1',
  'a=msid:filme123 faixa-audio',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111',
  'a=mid:1',
  'a=rtpmap:111 opus/48000/2',
  'a=fmtp:111 minptime=10;useinbandfec=1',
  'a=msid:microfone456 faixa-voz',
  'm=video 9 UDP/TLS/RTP/SAVPF 96',
  'a=rtpmap:96 H264/90000',
].join('\r\n');

test('SDP: só a seção do filme vira música, microfone segue voz', () => {
  const out = mungeOpusMusic(SDP, 'filme123');
  const [film, voice] = out.split('m=audio').slice(1);
  assert.match(film, /stereo=1/);
  assert.match(film, /usedtx=0/);
  assert.doesNotMatch(voice, /stereo=1/);
  assert.match(out, /H264/); // vídeo intocado
});

test('SDP sem fluxo local (espectador) declara receber estéreo', () => {
  const out = mungeOpusMusic(SDP, null);
  assert.match(out, /sprop-stereo=1/);
});

test('fiação: guia usa constraints do filme, mic usa as de voz', () => {
  const app = readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
  const rtc = readFileSync(new URL('../public/js/rtc.js', import.meta.url), 'utf8');
  assert.match(app, /audio: FILM_AUDIO_CONSTRAINTS/);
  assert.match(app, /audio: VOICE_AUDIO_CONSTRAINTS/);
  assert.match(app, /tuneFilmAudioTrack/);
  assert.match(rtc, /mungeOpusMusic/);
  assert.match(rtc, /FILM_AUDIO_BITRATE/);
});
