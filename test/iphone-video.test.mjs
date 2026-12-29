// Vídeo preto no iPhone de quem assiste (26/12/2026). Três causas
// travadas aqui: H.264 packetization-mode=0 negociado (Safari
// descarta os quadros), faixa de vídeo remota descartada na corrida
// com o anúncio da transmissão, e nenhuma recuperação quando o
// decoder do iPhone não parte.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { orderVideoCodecs } from '../public/js/rtc.js';

const app = readFileSync(new URL('../public/js/app.js', import.meta.url), 'utf8');
const rtc = readFileSync(new URL('../public/js/rtc.js', import.meta.url), 'utf8');
const room = readFileSync(new URL('../public/room.html', import.meta.url), 'utf8');

const codec = (mimeType, fmtp = '') => ({ mimeType, sdpFmtpLine: fmtp });

test('oferta de vídeo nunca inclui H.264 packetization-mode=0', () => {
  // Lista como o Chrome entrega: cada RTX logo depois do codec dele.
  const ordered = orderVideoCodecs([
    codec('video/VP8'),
    codec('video/rtx', 'apt=96'),
    codec('video/VP9', 'profile-id=0'),
    codec('video/rtx', 'apt=98'),
    codec('video/H264', 'level-asymmetry-allowed=1;packetization-mode=0;profile-level-id=640c34'),
    codec('video/rtx', 'apt=102'),
    codec('video/H264', 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f'),
    codec('video/rtx', 'apt=127'),
    codec('video/H264', 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640c34'),
    codec('video/rtx', 'apt=125'),
    codec('video/H264', 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=4d0032'),
    codec('video/rtx', 'apt=123'),
    codec('video/red'),
  ]);
  assert.deepEqual(ordered.map((c) => c.sdpFmtpLine || c.mimeType), [
    'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640c34',
    'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=4d0032',
    'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f',
    'video/VP8',
    // RTX só dos codecs mantidos: nada de apt de VP9/mode=0 removido.
    'apt=96',
    'apt=127',
    'apt=125',
    'apt=123',
  ]);
});

test('preferência usa capacidades de envio de quem transmite', () => {
  assert.match(rtc, /RTCRtpSender\.getCapabilities/);
  assert.match(rtc, /orderVideoCodecs\(codecs\)/);
});

test('ontrack sem streams[] não descarta a faixa (Safari)', () => {
  assert.match(rtc, /streams\[0\] \?\? new MediaStream\(\[track\]\)/);
});

test('faixa de vídeo remota é o filme, mesmo antes do anúncio', () => {
  assert.match(app, /track\?\.kind === 'video'/);
  assert.match(app, /function attachFilmStream/);
  // Anúncio chegando depois reanexa o filme guardado.
  assert.match(app, /state\.remoteFilm\?\.peerId === msg\.streamerId/);
});

test('espectador nasce mudo para o iOS tocar, desmuta no play', () => {
  assert.match(room, /<video id="stage-video" autoplay muted playsinline webkit-playsinline[^>]*hidden>/);
  assert.match(app, /video\.muted = true;\s*\n\s*video\.play\(\)/);
});

test('vigia de vídeo preto recupera em escada espaçada, sem desistir', () => {
  assert.match(app, /function startViewerWatch/);
  assert.match(app, /mesh\.nudgePeer\(peerId\)/);
  assert.match(app, /viewerAttempts/);
  assert.match(rtc, /restartIce\(\)/);
});

test('parar remove as faixas do filme, recomeçar readiciona (LOGE)', () => {
  assert.match(rtc, /#removeFilmSenders\(entry\)/);
  assert.match(rtc, /removeTrack\(sender\)/);
});

// Regressão de 27/12/2026 21:58: filme pausado, palco preto no
// iPhone. O vigia só olhava videoWidth/readyState: quadro preto
// decodificado passava como saudável e ninguém pedia quadro-chave
// novo — com a fonte parada o codificador não manda um sozinho.
test('vigia amostra o quadro preto e pede quadro-chave a quem transmite', () => {
  assert.match(app, /function sampleStageBlack/);
  assert.match(app, /isBlackFrame\(data\)/);
  assert.match(app, /readReceiveStats\(peerId\)/);
  assert.match(app, /send\(\{ type: 'refresh-video' \}\)/);
  assert.match(app, /mesh\.refreshVideo\(msg\.from\)/);
  assert.match(rtc, /refreshVideo\(peerId\)/);
  assert.match(rtc, /removeTrack\(sender\)/);
});

test('captura preta é vigiada a transmissão inteira e anunciada à sala', () => {
  assert.doesNotMatch(app, /samples > 25/);
  assert.match(app, /type: 'source-black', black: true/);
  assert.match(app, /type: 'source-black', black: false/);
});

test('tela cheia vira para paisagem sozinha no iPhone em retrato', () => {
  const css = readFileSync(new URL('../public/css/style.css', import.meta.url), 'utf8');
  assert.match(app, /immersive-rotated/);
  assert.match(app, /updateImmersiveRotation/);
  assert.match(css, /\.stage\.immersive\.immersive-rotated/);
  assert.match(css, /rotate\(90deg\)/);
  assert.match(css, /width: 100dvh; height: 100dvw/);
});
