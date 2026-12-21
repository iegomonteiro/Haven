// Áudio do HAVEN: filme é música, voz é voz — tratamentos separados.
//
// O som da transmissão (guia/arquivo/link) NÃO pode passar pelo
// processamento de chamada de voz: supressão de ruído, cancelamento
// de eco e ganho automático destacam as vozes e comem trilha,
// efeitos e som de fundo — foi exatamente o que o Iego ouviu no
// teste real (21/12/2026). O microfone da sala mantém o
// processamento dele, que é onde ele ajuda.

/** Bitrate do áudio do filme: Opus estéreo generoso, sem DTX. */
export const FILM_AUDIO_BITRATE = 160000;

/** Captura do som do filme: sem processamento de voz, estéreo. */
export const FILM_AUDIO_CONSTRAINTS = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
  channelCount: { ideal: 2 },
  sampleRate: { ideal: 48000 },
};

/** Microfone da sala: processamento de voz ligado, como deve ser. */
export const VOICE_AUDIO_CONSTRAINTS = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: { ideal: 1 },
};

/**
 * Marca a faixa do filme como música e reforça as constraints.
 * Vale para guia (getDisplayMedia) e para arquivo/link
 * (captureStream), onde a faixa nasce pronta.
 */
export function tuneFilmAudioTrack(track) {
  if (!track || track.kind !== 'audio') return;
  try { track.contentHint = 'music'; } catch { /* navegador antigo */ }
  try {
    track.applyConstraints?.(FILM_AUDIO_CONSTRAINTS)?.catch?.(() => {});
  } catch { /* constraint não suportada: segue com o que veio */ }
}

/** Parâmetros Opus de música/filme, preservando os demais. */
export function opusMusicFmtp(existing = '') {
  const params = new Map();
  for (const part of String(existing).split(';')) {
    const [key, value] = part.split('=').map((s) => s?.trim());
    if (key) params.set(key, value ?? '');
  }
  params.set('stereo', '1');
  params.set('sprop-stereo', '1');
  params.set('usedtx', '0'); // DTX corta fundo silencioso
  params.set('maxaveragebitrate', String(FILM_AUDIO_BITRATE));
  params.set('maxplaybackrate', '48000');
  return [...params.entries()]
    .map(([key, value]) => (value === '' ? key : `${key}=${value}`))
    .join(';');
}

/**
 * Ajusta o fmtp do Opus no SDP para modo música (estéreo, bitrate
 * generoso, sem DTX). Sem isso o Opus negocia como voz: mono e
 * bitrate baixo, com as vozes em destaque e o fundo fraco.
 *
 * Com `streamId`, só a seção de mídia daquele fluxo é ajustada —
 * quem transmite mantém a seção do microfone como voz. Sem
 * streamId (espectador respondendo), ajusta as seções de áudio
 * para declarar que recebe o filme em estéreo.
 */
export function mungeOpusMusic(sdp, streamId = null) {
  if (!sdp) return sdp;
  const lines = String(sdp).split(/\r\n|\n/);
  const sections = [];
  let current = [];
  for (const line of lines) {
    if (line.startsWith('m=') && current.length) {
      sections.push(current);
      current = [];
    }
    current.push(line);
  }
  if (current.length) sections.push(current);

  const adjusted = sections.map((section) => {
    if (!section[0]?.startsWith('m=audio')) return section;
    if (streamId && !section.some((l) => l.startsWith(`a=msid:${streamId} `))) {
      return section;
    }
    const opus = section
      .map((l) => l.match(/^a=rtpmap:(\d+) opus\/48000/i)?.[1])
      .find(Boolean);
    if (!opus) return section;
    let found = false;
    const out = section.map((line) => {
      const match = line.match(new RegExp(`^a=fmtp:${opus}\\s+(.*)$`));
      if (!match) return line;
      found = true;
      return `a=fmtp:${opus} ${opusMusicFmtp(match[1])}`;
    });
    if (!found) out.push(`a=fmtp:${opus} ${opusMusicFmtp('')}`);
    return out;
  });

  return adjusted.flat().join('\r\n');
}
