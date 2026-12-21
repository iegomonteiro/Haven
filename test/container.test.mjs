import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probeFileTracks } from '../public/js/container.js';
import { segmentStarts, schedulePlan, SEGMENT_SECONDS } from '../public/js/filmaudio.js';
import { needsDecodedAudio, preferredTrackIndex, trackLabel } from '../public/js/audiotracks.js';

// EBML mínimo montado à mão: EBML + Segment + Tracks, igual ao
// cabeçalho de um MKV dual audio (inglês AC3 padrão, PT-BR AC3).
function element(idBytes, payload) {
  const size = payload.length;
  const sizeBytes = size < 127 ? [0x80 | size] : [0x40 | (size >> 8), size & 0xff];
  return [...idBytes, ...sizeBytes, ...payload];
}
const uint = (id, value) => element(id, [value]);
const str = (id, value) => element(id, [...new TextEncoder().encode(value)]);
function trackEntry({ number, type, codec, language, name, isDefault }) {
  return element([0xae], [
    ...uint([0xd7], number),
    ...uint([0x83], type),
    ...str([0x86], codec),
    ...(language ? str([0x22, 0xb5, 0x9c], language) : []),
    ...(name ? str([0x53, 0x6e], name) : []),
    ...uint([0x88], isDefault ? 1 : 0),
    ...(type === 2
      ? element([0xe1], [
        ...element([0xb5], [0x47, 0x3b, 0x80, 0x00]), // 48000 float32
        ...uint([0x9f], 6),
      ])
      : []),
  ]);
}
function mkvBlob(tracks) {
  const tracksEl = element([0x16, 0x54, 0xae, 0x6b], tracks.flat());
  const segment = element([0x18, 0x53, 0x80, 0x67], tracksEl);
  const ebml = element([0x1a, 0x45, 0xdf, 0xa3], uint([0x42, 0x86], 1));
  return new Blob([new Uint8Array([...ebml, ...segment])]);
}

test('MKV dual audio AC3: lê faixas, idioma e codec do contêiner', async () => {
  const blob = mkvBlob([
    trackEntry({ number: 1, type: 1, codec: 'V_MPEG4/ISO/AVC' }),
    trackEntry({ number: 2, type: 2, codec: 'A_AC3', language: 'eng', name: 'English', isDefault: true }),
    trackEntry({ number: 3, type: 2, codec: 'A_AC3', language: 'por', name: 'Portugues', isDefault: false }),
  ]);
  const probe = await probeFileTracks(blob);
  assert.equal(probe.container, 'matroska');
  assert.equal(probe.audioTracks.length, 2);
  assert.deepEqual(
    probe.audioTracks.map((t) => [t.language, t.codec, t.default, t.audioIndex]),
    [['eng', 'ac3', true, 0], ['por', 'ac3', false, 1]],
  );
  assert.equal(probe.audioTracks[1].channels, 6);
  // PT-BR nasce selecionado e precisa decodificar (AC3 não toca).
  const selected = preferredTrackIndex(probe.audioTracks);
  assert.equal(selected, 1);
  assert.match(trackLabel(probe.audioTracks[1], 1), /★.*AC3.*PT-BR/);
  assert.equal(needsDecodedAudio(probe.audioTracks, selected, { nativeExposed: false }), true);
});

test('MKV dual audio AAC: PT-BR fora do padrão sem seletor nativo decodifica', async () => {
  const blob = mkvBlob([
    trackEntry({ number: 1, type: 1, codec: 'V_MPEG4/ISO/AVC' }),
    trackEntry({ number: 2, type: 2, codec: 'A_AAC', language: 'eng', isDefault: true }),
    trackEntry({ number: 3, type: 2, codec: 'A_AAC', language: 'por', isDefault: false }),
  ]);
  const { audioTracks } = await probeFileTracks(blob);
  assert.equal(preferredTrackIndex(audioTracks), 1);
  // Brave não expõe: sem decodificar, iria o inglês padrão.
  assert.equal(needsDecodedAudio(audioTracks, 1, { nativeExposed: false }), true);
  // Com seletor nativo exposto, caminho leve de sempre.
  assert.equal(needsDecodedAudio(audioTracks, 1, { nativeExposed: true }), false);
  // Faixa padrão AAC: nativo direto.
  assert.equal(needsDecodedAudio(audioTracks, 0, { nativeExposed: false }), false);
});

test('arquivo sem PT-BR: mantém a padrão e avisa pelo estado', async () => {
  const blob = mkvBlob([
    trackEntry({ number: 1, type: 1, codec: 'V_MPEG4/ISO/AVC' }),
    trackEntry({ number: 2, type: 2, codec: 'A_AAC', language: 'eng', isDefault: true }),
    trackEntry({ number: 3, type: 2, codec: 'A_AAC', language: 'spa', isDefault: false }),
  ]);
  const { audioTracks } = await probeFileTracks(blob);
  assert.equal(preferredTrackIndex(audioTracks), 0);
  assert.equal(audioTracks.some((t) => t.language === 'por'), false);
});

test('formato desconhecido retorna null (caminho nativo)', async () => {
  assert.equal(await probeFileTracks(new Blob(['não é filme'])), null);
  assert.equal(await probeFileTracks(null), null);
});

test('trechos cobrem o agora e a folga, sem passar do fim', () => {
  assert.deepEqual(segmentStarts(0, 3600), [0, 24, 48]);
  assert.deepEqual(segmentStarts(30, 3600), [24, 48, 72]);
  assert.deepEqual(segmentStarts(3590, 3600), [3576]);
  assert.equal(SEGMENT_SECONDS, 24);
});

test('agendamento sincroniza: trecho atrasado entra no meio', () => {
  const ahead = schedulePlan(48, 30);
  assert.equal(ahead.offset, 0);
  assert.ok(Math.abs(ahead.delay - 18.08) < 0.001);
  const late = schedulePlan(24, 30);
  assert.equal(late.offset, 6);
  assert.ok(late.delay < 0.2);
  assert.equal(schedulePlan(0, 30), null); // já passou inteiro
});
