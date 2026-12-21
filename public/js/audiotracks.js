// Seletor de faixa de áudio do arquivo (dual audio).
//
// Quem transmite quer só PT-BR. Quando o navegador expõe as faixas
// (HTMLMediaElement.audioTracks), a faixa em português nasce
// pré-selecionada e em destaque, e trocar não derruba a transmissão:
// só muda qual faixa está enabled no elemento, e o captureStream
// segue a faixa ativa. Nada de transcodificar no notebook fraco.
//
// Quando o navegador NÃO expõe as faixas (Brave/Chrome com MKV, por
// exemplo) ou o formato não toca (AC3/DTS), a interface avisa com
// honestidade em vez de fingir que selecionou.

const PORTUGUESE = /^(pt|por|pob|pt[-_]?br|portugu)/i;

export function isPortuguese(track) {
  if (!track) return false;
  return PORTUGUESE.test(track.language || '')
    || /portugu|pt[-_ ]?br|dublado/i.test(track.label || '');
}

const LANGUAGE_NAMES = {
  pt: 'Português', 'pt-br': 'Português (BR)', por: 'Português',
  en: 'Inglês', eng: 'Inglês', es: 'Espanhol', spa: 'Espanhol',
  fr: 'Francês', fra: 'Francês', de: 'Alemão', deu: 'Alemão',
  it: 'Italiano', ita: 'Italiano', ja: 'Japonês', jpn: 'Japonês',
  ko: 'Coreano', kor: 'Coreano', und: 'Sem idioma', '': 'Sem idioma',
};

/** Rótulo claro da faixa, com PT-BR e codec em destaque. */
export function trackLabel(track, index) {
  const lang = LANGUAGE_NAMES[(track?.language || '').toLowerCase()]
    ?? (track?.language || '').toUpperCase();
  const name = track?.label?.trim();
  let base = name && name.toLowerCase() !== lang.toLowerCase()
    ? `${lang} — ${name}`
    : lang;
  const codec = { ac3: 'AC3', eac3: 'E-AC3', dts: 'DTS', aac: 'AAC', truehd: 'TrueHD' }[track?.codec];
  if (codec && !base.toUpperCase().includes(codec)) base = `${base} · ${codec}`;
  return isPortuguese(track)
    ? `★ ${base} (PT-BR)`
    : `${base} · faixa ${index + 1}`;
}

/**
 * A faixa escolhida precisa ser decodificada pelo HAVEN (trechos),
 * em vez de ir pelo caminho nativo do elemento de vídeo?
 * - codec que o navegador não toca (AC3/DTS/TrueHD): sim;
 * - várias faixas, escolhida não é a padrão e o navegador não expõe
 *   o seletor (MKV no Brave): sim, senão vai a faixa errada;
 * - elemento sem áudio capturado: sim.
 * Fora isso, caminho nativo, leve como sempre foi.
 */
export function needsDecodedAudio(tracks, selectedIndex, { nativeExposed = false, capturedAudio = 1 } = {}) {
  const list = [...(tracks ?? [])];
  const selected = list[selectedIndex];
  if (!selected) return false;
  if (selected.codec && !['aac', 'mp3', 'opus', 'vorbis', 'flac', 'pcm'].includes(selected.codec)) return true;
  if (capturedAudio === 0) return true;
  if (list.length > 1 && !selected.default && !nativeExposed) return true;
  return false;
}

/**
 * Índice da faixa que nasce selecionada: PT-BR se existir, senão a
 * que o navegador já deixou ativa, senão a primeira. -1 sem faixas.
 */
export function preferredTrackIndex(tracks) {
  const list = [...(tracks ?? [])];
  if (!list.length) return -1;
  const pt = list.findIndex(isPortuguese);
  if (pt >= 0) return pt;
  const enabled = list.findIndex((t) => t.enabled);
  return enabled >= 0 ? enabled : 0;
}

/** Liga só a faixa escolhida; as outras calam. Retorna o índice. */
export function selectTrack(tracks, index) {
  const list = [...(tracks ?? [])];
  list.forEach((track, i) => { track.enabled = i === index; });
  return list.length ? Math.min(Math.max(index, 0), list.length - 1) : -1;
}

/**
 * Estado honesto do seletor para a interface:
 * - 'tracks': navegador expôs as faixas, seletor funciona;
 * - 'single': uma faixa só, nada para escolher;
 * - 'hidden': navegador não expõe as faixas deste arquivo;
 * - 'silent': arquivo sem faixa de áudio tocável (AC3/DTS).
 */
export function selectorState(tracks, capturedAudioTracks) {
  const list = [...(tracks ?? [])];
  if (list.length > 1) return 'tracks';
  if (list.length === 1) return 'single';
  return capturedAudioTracks > 0 ? 'hidden' : 'silent';
}

export const SELECTOR_NOTES = {
  hidden: 'O navegador não expõe as faixas deste arquivo, então vai a faixa padrão dele.',
  silent: 'Este arquivo veio sem áudio tocável aqui.',
  single: 'Uma faixa de áudio só neste arquivo.',
  decoded: 'Áudio decodificado pelo HAVEN direto do arquivo — quem assiste ouve essa faixa.',
  noPortuguese: 'Este arquivo não tem faixa em português; vai a faixa selecionada.',
};
