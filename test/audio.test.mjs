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
  // Mic tenta as constraints de voz primeiro, com fallback se o
  // Safari recusar — recusar constraint não pode travar o botão.
  assert.match(app, /VOICE_AUDIO_CONSTRAINTS,\n\s+\{ echoCancellation: true/);
  assert.match(app, /getUserMedia\(\{ audio \}\)/);
  assert.match(app, /tuneFilmAudioTrack/);
  assert.match(rtc, /mungeOpusAudio/);
  assert.match(rtc, /FILM_AUDIO_BITRATE/);
});

// Voz nos dois sentidos (21/12/2026): ela não ouvia ele e ele não
// ouvia ela. Causas tratadas: SDP do espectador negociando o mic
// como música, <audio> remoto sem play() no iOS, renegociação a
// cada toggle do mic e DTX cortando fala.
import {
  VOICE_AUDIO_BITRATE,
  mungeOpusAudio,
  opusVoiceFmtp,
} from '../public/js/audio.js';

test('Opus da voz: mono, FEC, bitrate folgado, sem DTX', () => {
  assert.ok(VOICE_AUDIO_BITRATE >= 48000);
  const fmtp = opusVoiceFmtp('minptime=10;useinbandfec=1;usedtx=1;stereo=1');
  assert.match(fmtp, /stereo=0/);
  assert.match(fmtp, /sprop-stereo=0/);
  assert.match(fmtp, /usedtx=0/);
  assert.match(fmtp, /useinbandfec=1/);
  assert.match(fmtp, new RegExp(`maxaveragebitrate=${VOICE_AUDIO_BITRATE}`));
});

test('SDP do espectador: filme é música, mic dela é voz', () => {
  const out = mungeOpusAudio(SDP, { filmStreamId: 'filme123', voiceStreamId: 'microfone456' });
  const [film, voice] = out.split('m=audio').slice(1);
  assert.match(film, /stereo=1/);
  assert.match(film, new RegExp(`maxaveragebitrate=${FILM_AUDIO_BITRATE}`));
  assert.match(voice, /stereo=0/);
  assert.match(voice, /usedtx=0/);
  assert.match(voice, new RegExp(`maxaveragebitrate=${VOICE_AUDIO_BITRATE}`));
  assert.doesNotMatch(voice, /stereo=1/);
});

test('SDP de quem transmite: voz remota não vira música', () => {
  const out = mungeOpusAudio(SDP, { filmStreamId: 'filme123', voiceStreamId: null });
  const [film, voice] = out.split('m=audio').slice(1);
  assert.match(film, /sprop-stereo=1/);
  assert.match(voice, /sprop-stereo=0/);
});

test('fiação da voz: play no iOS, volume, quem fala, sem renegociar', () => {
  const app = readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
  const rtc = readFileSync(new URL('../public/js/rtc.js', import.meta.url), 'utf8');
  const room = readFileSync(new URL('../public/room.html', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../public/css/style.css', import.meta.url), 'utf8');
  assert.match(app, /playVoiceAudio/);
  assert.match(app, /btn-unlock-audio/);
  assert.match(app, /voice-volume/);
  assert.match(app, /startLevelMeter/);
  assert.match(app, /Microfone ligado/);
  assert.match(app, /new MicController/); // intenção separada da faixa
  assert.match(rtc, /replaceTrack/);
  assert.match(rtc, /restartIce/);
  assert.match(rtc, /VOICE_AUDIO_BITRATE/);
  assert.match(room, /id="voice-volume"/);
  assert.doesNotMatch(room, /id="voice-audios" hidden/);
  assert.match(css, /\.people li\.speaking/);
});

// Eco da voz na transmissão (26/12/2026): compartilhar tela
// inteira/janela captura o som do SISTEMA, com a voz da sala dentro.
// A guarda abaixa a faixa transmitida enquanto alguém fala; na guia
// o áudio é só da guia e nada disso entra.
test('fiação: guarda anti-eco só fora da guia, voz separada', () => {
  const app = readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
  assert.match(app, /systemAudio: 'include'/);
  assert.match(app, /surface !== 'browser' && guardSystemAudio\(stream\)/);
  assert.match(app, /state\.speaking\]\.some\(\(id\) => id !== state\.selfId\)/);
  assert.match(app, /ducked \? 0\.03 : 1/);
  assert.match(app, /stopScreenGuards\(\)/);
  // Filme segue música sem processamento de voz; mic segue voz.
  assert.equal(FILM_AUDIO_CONSTRAINTS.echoCancellation, false);
  assert.equal(VOICE_AUDIO_CONSTRAINTS.echoCancellation, true);
});
