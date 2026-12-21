import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isPortuguese, preferredTrackIndex, selectTrack, selectorState, trackLabel,
} from '../public/js/audiotracks.js';

const dual = () => [
  { language: 'en', label: 'English', enabled: true },
  { language: 'pt-BR', label: 'Português', enabled: false },
];

test('dual audio: PT-BR nasce pré-selecionado, mesmo não sendo a padrão', () => {
  const tracks = dual();
  assert.equal(preferredTrackIndex(tracks), 1);
  selectTrack(tracks, preferredTrackIndex(tracks));
  assert.deepEqual(tracks.map((t) => t.enabled), [false, true]);
});

test('trocar de faixa liga só a escolhida', () => {
  const tracks = dual();
  selectTrack(tracks, 1);
  selectTrack(tracks, 0);
  assert.deepEqual(tracks.map((t) => t.enabled), [true, false]);
});

test('PT-BR em destaque no rótulo; outras faixas nomeadas', () => {
  const tracks = dual();
  assert.match(trackLabel(tracks[1], 1), /★.*PT-BR/);
  assert.match(trackLabel(tracks[0], 0), /Inglês/);
  assert.equal(isPortuguese({ language: 'por', label: '' }), true);
  assert.equal(isPortuguese({ language: '', label: 'Dublado' }), true);
  assert.equal(isPortuguese({ language: 'en', label: 'English' }), false);
});

test('sem PT-BR, mantém a faixa ativa do navegador', () => {
  const tracks = [
    { language: 'en', label: '', enabled: false },
    { language: 'es', label: '', enabled: true },
  ];
  assert.equal(preferredTrackIndex(tracks), 1);
  assert.equal(preferredTrackIndex([]), -1);
});

test('estado honesto: expostas, única, escondidas ou sem áudio', () => {
  assert.equal(selectorState(dual(), 1), 'tracks');
  assert.equal(selectorState([dual()[0]], 1), 'single');
  assert.equal(selectorState([], 1), 'hidden'); // Brave/MKV: faixa padrão
  assert.equal(selectorState(undefined, 0), 'silent'); // AC3/DTS
});
