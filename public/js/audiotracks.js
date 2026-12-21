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

/** Rótulo claro da faixa, com PT-BR em destaque. */
export function trackLabel(track, index) {
  const lang = LANGUAGE_NAMES[(track?.language || '').toLowerCase()]
    ?? (track?.language || '').toUpperCase();
  const name = track?.label?.trim();
  const base = name && name.toLowerCase() !== lang.toLowerCase()
    ? `${lang} — ${name}`
    : lang;
  return isPortuguese(track)
    ? `★ ${base} (PT-BR)`
    : `${base} · faixa ${index + 1}`;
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
  hidden: 'O navegador não expõe as faixas de áudio deste arquivo, então vai a faixa padrão dele. Para garantir PT-BR, converte o arquivo deixando só a faixa PT-BR em AAC (MP4).',
  silent: 'Este arquivo veio sem áudio tocável aqui (MKV com AC3/DTS costuma acontecer). Converte a faixa PT-BR para AAC num MP4 que o som vai junto.',
  single: 'Uma faixa de áudio só neste arquivo.',
};
